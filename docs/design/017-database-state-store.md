# 017 – Database for server state and daily statistics history, part 1 (design)

- **Status:** Draft (reworked 2026-12-02 and 2026-12-03: repositories, erasure by compaction)
- **Date:** 2026-12-01
- **Spec:** [017 – Database for server state](../specs/017-database-state-store.md)
- **Next agent:** developer (only after the user has reviewed this design)

## Summary
The JSON state file is replaced by a relational SQLite database (built-in `node:sqlite`, no ORM).
The limit rules become pure decisions; the service layer runs each limit operation as one
`BEGIN IMMEDIATE` transaction that calls a `ClientRepository` and a `StatsRepository`. These
issue targeted prepared statements for one client and the counters concerned, and are the only
place with SQL. Deleted client data is unreachable at once; the cleanup at key expiry and at
start also runs `VACUUM`, which erases the leftover fragments (FR-8, user decision).

## Decisions

### D-1: `node:sqlite`, synchronous, no new dependency

- **Choice:** the built-in module, class `DatabaseSync`; no ORM (user's decision); nothing to
  install. Node 26 rates it *release candidate* (accepted). Node 26.11 deprecated the name
  `DatabaseSync` in documentation only; keep it, older 26.x and `@types/node` know only it.

### D-2: Layers, repositories and transactions

Layers: route and handler (HTTP, unchanged) → service and rules (`CommandLimits`, recorders,
metrics, `rules.ts`; know only `StateDatabase` and the repository interfaces) → repositories
(`src/server/state/sqlite/`, the only place with SQL).

- **Choice:** `StateDatabase.transact(fn)` gives `fn` the two repositories bound to one
  transaction. A service operation (for example *admit*) is one `transact`: read the rows
  concerned, decide with a pure rule function, write only what changes. `read(fn)` gives
  read-only views, so a metrics read cannot write (FR-2).
- **Rules:** `rules.ts` keeps constants, `nextUtcMidnight` and decision types, and becomes pure
  decision functions over small inputs (hit count, limits, AI block, day count, cap).
- **SQL rules:** values only as prepared-statement parameters; `exec()` only for fixed SQL
  (migrations, pragmas, transaction control, `VACUUM`); rows validated with Valibot; an id that
  is not a pseudonym (`keyIdOf` null) is rejected. `fn` is synchronous, may run again on retry.

### D-3: Rollback journal `DELETE`, not WAL; pragmas

- **Choice:** per connection `journal_mode=DELETE`, `secure_delete=ON`, `foreign_keys=ON`,
  `temp_store=MEMORY`, `synchronous=EXTRA`; verified, else unusable (`connection.ts`).
- **Why:** the journal is deleted at commit, so `VACUUM` leaves no journal copy of old pages (WAL
  keeps page images until a checkpoint). `temp_store=MEMORY` keeps `VACUUM`'s work copy in memory
  (database size, at most 10 MB), not in a temporary file. `secure_delete` is **no longer relied
  on** (the spike showed it leaves index fragments); it stays because it costs little, zeroes
  freed cells and pages between cleanups and no test depends on it.

### D-4: FR-8, unreachable at once, erased by compaction

- **Spike result:** with SQLite 3.54.0 (bundled with Node 26.13) the byte search failed on 4 of 7
  seeds: `rebuildPage` does not zero the gap of a leaf page, so old index cells (pseudonym, time,
  rowid) stay in `client_hit_client` and `client_hit_at`. My earlier source reading was wrong.
- **Unreachable at once:** deletes are plain `DELETE`s in the state change's transaction;
  afterwards no repository method, query or metrics answer returns the data.
- **Erasure:** the sweep (key expiry, start) runs `compact()` after its transaction: `VACUUM` on
  a fresh connection, which rebuilds the file from live rows (the SQLite documentation names it
  for removing deleted content). Never per deletion or request (AC-10); no flag, trigger, timer.
- **Journal and temporary files:** `VACUUM` is one transaction; its journal holds the old pages
  and is deleted at commit; the file is truncated to the new size. A crash or full disk leaves a
  hot journal or a rolled-back file that still has fragments; the next open recovers it, the
  cleanup counts as failed and the retry runs `VACUUM` again. Freed file-system blocks are out of
  scope (spec). If the byte test still finds a trace after `VACUUM`, work stops and the user
  gets the trade-off; nothing is decided silently.
- **Straggler guard:** a command in flight at midnight carries an old-key pseudonym; the scoped
  database ignores client writes whose pseudonym is not of the live key (the old store purged
  them at once), so no such row or fragment appears after the cleanup.

### D-5: One connection per operation, non-blocking busy wait

- **Choice:** each `transact`/`read` opens the database, ensures the structure and closes it.
  SQLite's busy timeout stays 0. On busy (also at `COMMIT`) roll back, sleep asynchronously and
  repeat up to today's 3 s, then throw `StateUnavailableError`. `compact()` uses the same loop;
  `VACUUM` cannot run inside a transaction and needs the exclusive lock, so it is a separate
  step after the sweep's `transact`, and another process holding a lock makes it fail busy at
  once. In this process every database call is synchronous, so requests wait only for its
  duration, bounded by the size bound (AC-24).
- **Alternatives considered:** a shared connection (keeps writing to a file the owner replaced);
  SQLite `busy_timeout` (blocks the process). `BEGIN IMMEDIATE` makes each operation one step
  across processes (FR-4); no `await` inside a transaction.

### D-6: Versioned, additive-only schema

- **Choice:** ordered fixed SQL migrations; version in `PRAGMA user_version`. If lower than the
  code's: `BEGIN IMMEDIATE`, re-read, apply missing steps and the version, commit. A higher
  version is used as is. Nothing is repaired or deleted. Schema 1 stays as in `migrations.ts`.
- **Rules for later releases (FR-11):** add only tables, or columns that are nullable or have a
  default; name columns in every statement; upsert; ignore and keep unknown result names and
  `app_state` keys; renaming or removing takes two releases.

### D-7: Housekeeping; history days only move forward

- **Choice:** every write operation starts with `prune(tx, now)`: delete expired hits, then
  clients with no live hit, cooldown or in-flight mark, an expired AI block, and days before
  `oldestKeptDay`. The current day is `max(day of now, newest stored day)`, so an operation with
  an earlier time (just before midnight, a clock correction) cannot rewrite a finished day; it
  counts into the newest one (differs from today only in that edge case).

### D-8: Old state files are removed at start

`register()` in `instrumentation.ts` first removes `state.json`, `state.lock` and
`state.json.<pid>.tmp` from `STATE_DIR` (nothing else), then runs the sweep. Files are tried
independently; a failure is logged, never stops the start, retried at the next start.
**D-9: no backup of any kind** (spec): no export tool; the runbook says so.

## Dependencies

None to add, remove or update; `node:sqlite` is built in, types from `@types/node` 26.6.6.

## Components

| Component | Responsibility | Folder |
|---|---|---|
| Database access, repositories | open, pragmas, migrations, busy retry, SQL, validation, `compact` | `src/server/state/sqlite/` |
| Contracts, rules, services | interfaces, pure decisions, `prune`, limits, recording, metrics read, scoped database, sweep, old-file removal | `src/server/state/`, `metrics/`, `privacy/`, `src/instrumentation.ts` |
| Terms, deployment, docs | FR-15 text and version; verify script, runbook, README | `src/components/terms/`, `messages/`, `deploy/` |

**Existing code that changes**

- Removed: `FileStateStore`, factory and test; `StateData`, `StateStore`, `stateDataSchema`,
  `EMPTY_STATE` (`Clock`, `StateUnavailableError` stay); `pruneState` and the transforms in
  `rules.ts`; `purgeForeignClients`.
- Rewritten: `rules.ts` and its tests; `limits.ts`; `ClientScopedStateStore` (scoped database:
  `deleteOtherKeys` first, straggler guard); `sweepJob` (adds `compact`); `createScopedStateStore`.
- Adapted with tests: recorders, metrics handler, snapshot and services, command services and
  route, `instrumentation.ts`. Unchanged: `keyExpirySweeper` (its retry covers `compact`), UI.
- **Reusable uncommitted work:** `state/sqlite/connection.ts` (add `compact`, fix its FR-8
  comment), `migrations.ts` (schema 1 unchanged; fix the comment tying `INSERT OR REPLACE` to
  `secure_delete`), `src/test/traceSearch.ts` (as is), `noTrace.test.ts` (generator, level
  checks and controls stay; assertions change, see *Testing*).

## Data flow

1. `db.transact(tx => ...)`: create `STATE_DIR`, open, pragmas, migrate, `BEGIN IMMEDIATE`; the
   scoped database runs `deleteOtherKeys`, then `prune(tx, now)`.
2. *recordHit*: `getHitsSince`, pure decision, `addHit` if allowed. *admit*: limits, AI block and
   day count are read and decided, then `incrementAiCalls` and `startInflight`. Others: upserts.
3. `COMMIT`, close. Busy: roll back, wait, repeat. Other error: roll back, close, throw.
4. Metrics: `db.read` returns today's figures and the live key's in-flight count; nothing is
   written; `buildSnapshot` takes them instead of a whole state.
5. Sweep (key expiry and start; start first removes old files): discard the expired key, one
   `transact` (migration, `deleteOtherKeys`, `prune`), then `compact()`. A failure of either
   step is logged and retried by the existing 60 s retry timer, which repeats both steps.

## Interfaces

Unchanged: `StateUnavailableError`, `Clock`, `CommandLimits` methods, API contracts.
```ts
/** src/server/state (contracts) */
export interface StateDatabase {
  transact<T>(fn: (tx: StateTransaction) => T): Promise<T>; // fn synchronous
  read<T>(fn: (tx: StateReader) => T): Promise<T>;          // read-only views
  compact(): Promise<void>;                                 // VACUUM; sweep only
}
export interface StateTransaction { clients: ClientRepository; stats: StatsRepository }
export interface StateReader { // views of the two repositories without writes
  clients: Pick<ClientRepository, "getInflightCount">; stats: Pick<StatsRepository, "getCurrentDayData">;
}
export interface ClientRepository {
  getHitsSince(clientId: string, since: number): { count: number; oldest: number | null };
  addHit(clientId: string, at: number): void;               // creates the client if absent
  getLiveLimits(clientId: string, now: number): { cooldownUntil?: number; inflightUntil?: number };
  startInflight(clientId: string, until: number): void;  clearInflight(clientId: string): void;
  completeWithCooldown(clientId: string, until: number): void; // also clears in-flight
  getInflightCount(now: number, validKeyId: string | null): number;
  deleteExpired(now: number): void;
  deleteOtherKeys(validKeyId: string | null): void;         // null: every client
}
export interface DailyStats { day: string; count: number; tokens: number; results: ResultCounts }
export interface StatsRepository {
  currentDay(now: number): string;                          // max(day of now, newest stored)
  getCurrentDayData(now: number): DailyStats;                     // zeros when no row
  incrementAiCalls(day: string): void;  addTokens(day: string, tokens: number): void;
  incrementResult(day: string, result: ResultKey): void;
  getAiBlockedUntil(now: number): number | null;  blockAiUntil(until: number): void;
  deleteExpired(now: number): void;                         // expired block, days out of range
}
export function oldestKeptDay(today: string): string;       // today minus 29 UTC days
/** src/server/privacy: never rejects; logs error codes only. */
export function removeLegacyStateFiles(dir: string, log: (code: string) => void): Promise<void>;
```

### Database (`STATE_DIR/geogrind.db`, schema version 1)

```sql
CREATE TABLE client (                                  -- pseudonym only; key_id = its prefix
  id TEXT PRIMARY KEY, key_id TEXT NOT NULL, cooldown_until INTEGER, inflight_until INTEGER
) STRICT, WITHOUT ROWID;
CREATE TABLE client_hit (
  id INTEGER PRIMARY KEY, at INTEGER NOT NULL,
  client_id TEXT NOT NULL REFERENCES client(id) ON DELETE CASCADE
) STRICT;
CREATE INDEX client_hit_client ON client_hit (client_id, at);
CREATE INDEX client_hit_at ON client_hit (at);
CREATE TABLE daily_stats (                             -- day: UTC "YYYY-MM-DD"
  day TEXT PRIMARY KEY, ai_calls INTEGER NOT NULL DEFAULT 0, tokens INTEGER NOT NULL DEFAULT 0
) STRICT, WITHOUT ROWID;
CREATE TABLE daily_result (                            -- result: ResultKey; no row means zero
  day TEXT NOT NULL REFERENCES daily_stats(day) ON DELETE CASCADE,
  result TEXT NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (day, result)
) STRICT, WITHOUT ROWID;
CREATE TABLE app_state (key TEXT PRIMARY KEY, value INTEGER NOT NULL) STRICT, WITHOUT ROWID;
```

**Part 2 (AC-22)** adds a read-only range query (`SELECT ... FROM daily_stats WHERE day BETWEEN
? AND ?`, same on `daily_result`); the caller fills gaps with zero; nothing stored changes.

**Size bound (NFR-5, AC-21).** History: at most 30 day rows and 210 result rows, under 100 KB.
A client row is about 80 bytes, a hit about 110 bytes with its index entries, kept until the first
change after 60 s. **Main file at most 10 MB, all database files at most 20 MB** for up to 20,000
hits in any 60 s (far above the host); the 20 MB includes the journal of a write or of `VACUUM`
(the extra disk of NFR-5), and `VACUUM` needs the database size in memory. Compaction shrinks the
file to its live size. Design 013 reserves 0.5 GB.

## External services
None added or changed (NFR-1); no new environment variable.

## Error handling

- Busy beyond the limit, cannot open/read/write, disk full, corrupt, unusable structure, invalid
  row, non-pseudonym id → `StateUnavailableError`; commands and metrics answer `error`, the AI is
  not called, the file is left alone, no restart needed afterwards (FR-12, NFR-6). One `[state]`
  log line: fixed text and SQLite's numeric code, never messages or values (NFR-7).
- Failed migration → rolled back, retried at next open (FR-10). Failed old-file removal → logged
  (FR-9). Failed cleanup step, including `VACUUM` (busy past the lock wait, disk full, killed,
  I/O error) → database intact (rolled back at once or at next open), error name logged by the
  sweeper, the 60 s retry repeats both steps (FR-5, FR-8).

## Deployment, rollback and documentation

- No host step or new variable; the database appears at first start in `/var/lib/geogrind` (0700,
  `UMask=0077`) (FR-13). `deploy/verify.sh` also expects 404 for `/geogrind.db`,
  `/.data/geogrind.db` and their `-journal` names.
- Rollback to 2.0.0: it ignores the database and starts a new `state.json`; the next roll-forward
  removes it and finds the history intact (FR-11).
- Runbook, README, env examples (FR-14): stored data, retention, deletion and erasure times,
  one-time reset, rollback (replaces the advice to delete `state.json`), no backup (D-9);
  recovery: stop the service, move `geogrind.db` **with** any `geogrind.db-journal` away, start;
  delete the moved files, as they may hold client records.

## Requirement traceability

| Requirement | Covered by |
|---|---|
| FR-1..7, FR-12 / AC-1..9, AC-15 | D-1, D-2, D-5, D-7, schema, privacy; T-2, T-3 |
| FR-8 / AC-7, AC-10, AC-24 | D-3, D-4, D-5, sweep; T-1, T-2, T-3 |
| FR-9..11 / AC-11..14 | D-8, D-6, rollback; T-2, T-4, T-6 |
| FR-13..16 / AC-16..19 | deployment, documentation, D-9, terms; T-5, T-6 |
| NFR-1..9 / AC-20..23 | D-1, D-2, D-5, D-6, size bound, part 2, Testing; all tasks |

## Implementation plan

1. **T-1: Verify the module and compaction** – `node:sqlite` imports without a warning,
   type-checks, runs in Vitest (node environment) and in a standalone `next build` with the
   instrumentation hook. Rework the spike (D-4, *Testing*) to pass with `VACUUM`; add `compact`
   to `connection.ts`. Done when: it passes; otherwise stop and report. Covers: FR-8.
2. **T-2: SQLite store** – access, migrations, repositories, `prune`, `compact`, tests; not wired
   in. Done when: store tests pass (AC-4, 5, 9, 10, 13, 15, 21, 24). Covers: FR-1, FR-3..8,
   FR-10..12, NFR-5..8.
3. **T-3: Switch the app** – rules, `CommandLimits`, recorders, metrics, scoped database, sweep
   job (transaction, then `compact`), factory and routes use the repositories; remove the file
   store; move tests. Done when: checks and smoke pass, no `state.json` appears, answers equal
   the previous release (AC-2), AC-7 passes. Covers: FR-1..5, FR-8, FR-12.
4. **T-4: Remove old state files** (D-8). Done when: AC-11, AC-12 pass. Covers: FR-9.
5. **T-5: Terms** – FR-15 text in both catalogues, new version. Done when: AC-18, AC-19 pass (the automated test of AC-18 was removed at the
   user's request; it is checked manually).
6. **T-6: Deployment and documentation** – verify script, runbook, README, env examples, minor
   version bump; start 2.0.0 on the new database. Done when: checks, build and smoke pass.
   Covers: FR-11, FR-13, FR-14.

## Testing

Vitest, node environment, temporary folders, real SQLite, injected clock and timers.

- Rules as pure functions; service and handler scenarios on the real store (AC-2); metrics reads
  leave file bytes unchanged; days 0–30, gaps, an earlier time. Parallel calls, a real second
  process, a process killed inside a transaction, a failing write (AC-4, AC-5).
- FR-8 (D-4), on the existing spike (`noTrace.test.ts`, `traceSearch.ts`): several seeds,
  b-trees of several levels, random inserts, deletes, expiries, cascade deletes; then (a) at
  once, no repository method, query or metrics answer returns a deleted pseudonym or time; (b)
  after `compact`, with a connection still open, the byte search of every file (text, decimal,
  6/8-byte big-endian) finds none; (c) the same after a failed `compact` (a second connection
  holding a lock; a hot journal from a copy made inside an open write) and its retry; (d)
  sensitivity: before `compact` some seed shows fragments, live-data controls are found.
  `user_version` and live data survive `compact`; none runs per deletion or request. Never
  weaken it. At the user's request the byte-search tests of (c), the temporary-file watcher and
  its sensitivity check were removed; (a), (b) and the fragments-before-`compact` check of (d)
  remain, and the retry after a failed cleanup is covered by the sweep job tests.
- AC-24: simulated requests during the cleanup wait no longer than the lock wait; `compact` at
  the size bound takes well under it and fails fast when busy.
- Quotes and SQL text stored literally; a non-pseudonym id rejected; migration with a test
  second step; a higher version with extra column, table, result name and key. Garbage file,
  unwritable path, missing table, invalid row, held lock: timely error, file unchanged, log
  without content (AC-15). Old files, size bound, terms. Manual: AC-14, AC-16..AC-20.

## Risks / open questions

- Unverified until T-1: that `VACUUM` leaves no trace (incl. that `temp_store=MEMORY` keeps its
  work copy out of files) and its duration at the size bound (it blocks the event loop).
- D-7 changes a midnight and clock-correction edge case FR-2 does not mention. While 2.0.0 runs
  after a rollback, this release's client records stay in the unused database until roll-forward.
