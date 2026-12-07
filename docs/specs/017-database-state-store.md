# 017 – Database for server state and daily statistics history (part 1)

- **Status:** Draft
- **Date:** 2026-12-01
- **Next agent:** architect

## Original request

Part 1 of introducing a database into GeoGrind (branch `feature/sqlite-state-store`).

Goals stated by the user:

- Replace the JSON file `.data/state.json` with a small database and a backend around it.
- The backend stays part of the GeoGrind app (no new project or separate service).

Proposed by the main session; the user then approved starting part 1 on this basis:

- SQLite through the built-in `node:sqlite` is the proposed database (the final check, e.g.
  maturity in Node 26, belongs to the architect). No ORM for now. Docker is not part of this; it
  comes later and separately.
- Data to store: per-client limit records (the client id stays the keyed HMAC pseudonym, never a
  raw IP; hits, cooldownUntil, inflightUntil; purged on key rotation at UTC midnight as today,
  spec 011), daily statistics (day, AI call count, tokens, counts per result) and the global
  aiBlockedUntil.
- Schema idea (design input only, the architect decides): `client`, `client_hit`, `daily_stats`,
  `daily_result`, `app_state`.
- Daily statistics are kept as history. The proposal was 30 days (the user had suggested a week
  or a month).
- Part 1 is mainly backend work: no new API, and `/api/command` and `/api/metrics` behave the
  same. The only visible change is the corrected terms sentence with a new terms version (see the
  decisions below). History starts being stored already in this part.
- Existing `state.json` data is not migrated (explicitly confirmed by the user). The old file
  contains client pseudonyms, so it should not stay behind on the server.
- Concerns to cover: atomic limit checks (transactions), schema migrations that survive a
  rollback to the previous release, deployment, backups, tests, deleted client data possibly
  lingering in the database file or its write-ahead log (privacy), and whether the terms/privacy
  notice (CZ/EN) text needs a change.
- Part 2 (later, separate spec, planned branch `feature/metrics-history`): 7/30-day history in
  the Metrics tab with a new API endpoint and charts.
- A failed-command error log is a possible later step.

Decisions of the user after reading the drafts (relayed by the main session, 2026-12-01):

- History of 30 UTC days: confirmed.
- No backup at all, neither automatic nor a documented manual copy: confirmed.
- Latency / response time in the history: not needed.
- The terms promise that a client record is deleted at the latest 60 seconds after the client's
  last command, but on an idle server it stays longer. Final decision (it reverses an earlier
  choice of a new deletion timer, and an earlier confirmation that the terms stay unchanged): no
  new timer, records are deleted as today; the Czech and English text is corrected and the terms
  version is raised, so the start-up notice appears again. The agreed wording is in FR-15.

Decisions of the user after an implementation spike (relayed by the main session, 2026-12-02):

- The spike showed that deleting rows does not erase their data from the database file: with the
  bundled SQLite (3.54.0, Node 26.13), a rollback journal and secure deletion switched on, old
  index entries of deleted client rows (pseudonym, time, row number) stay in unused space of
  the file's pages. Erasing them right after every deletion would need compacting the whole
  database after every deleting step.
- Decision: no compaction after every deletion. Deleted client data may remain as unreachable
  fragments in the database file until the next cleanup at key expiry (midnight UTC) or at
  server start, where the database is compacted so that no trace remains afterwards. Reason:
  a pseudonym is valid only until its key is destroyed at midnight UTC, after which it can no
  longer be linked to an IP address; the existing midnight and start-up cleanup (with its retry)
  is reused, with no new timer or trigger.
- The terms sentence was adjusted to match this; the user confirmed the wording in FR-15.

## Goal

Keep the server's limit data and daily statistics in a small database inside the GeoGrind app
instead of one JSON file, start collecting a history of daily statistics for later display, and
make the terms state truthfully when client records are deleted. Apart from that corrected
sentence and the start-up notice appearing again, visitors notice no difference.

## Scope

### In scope

- Storing client limit records, daily statistics and the global AI block in a database.
- Keeping a bounded history of daily statistics.
- Creating and upgrading the database structure automatically, safe for rollback.
- Removing the old state file and its leftovers without migrating their content.
- Erasing leftovers of deleted client records from the database files at key expiry and at
  server start.
- Correcting the Czech and English terms sentence about client records, with a new terms version.
- Deployment, rollback, documentation and automated tests for the above.

### Out of scope

- Any new or changed API, including one for the history (part 2).
- Any UI change or new text other than FR-15; showing the history (part 2).
- Other changes to the terms or start-up notice texts.
- A new timer or any other new trigger for deleting client records or erasing their leftovers.
- Erasing leftovers of deleted client records from the database files right after each deletion.
- Migrating data from `state.json`.
- A separate backend project, service or database server; several instances.
- Docker.
- An error log of failed commands.
- Latency or response time in the history.
- Persisting what lives only in memory today (last-hour window, latency, last AI figures,
  Nominatim status, pseudonym key).
- Changes to limit values, cooldown, in-flight rule, daily cap, result codes or key rotation.
- Changes to how long the in-memory metrics window keeps pseudonyms (one hour).
- Backups of any kind; export or administration tools for the database.

## User stories

- As a visitor, I want the app to behave as before so that the change does not affect me.
- As a visitor, I want my expired client data to be really erased and the terms to say
  truthfully when that happens, so that my privacy is protected.
- As the owner, I want limits and statistics stored in a database so that history can be
  displayed later.
- As the owner, I want to deploy and roll back as before, without manual database work.

## Functional requirements

- FR-1 Database as the only store: client limit records, today's statistics and the global AI
  block are stored in a database that is part of the app, in the configured state folder
  (`STATE_DIR`, default `.data/`). The server no longer reads or writes `state.json`.
- FR-2 Unchanged behaviour: `/api/command` and `/api/metrics` keep their requests, responses,
  status codes and rules (rate limit, cooldown, in-flight mark, daily cap, AI block, today's
  figures by UTC day, commands in progress). Reading metrics changes nothing in the stored data.
  Nothing visible changes in the UI except FR-15.
- FR-3 Persistence: stored data survives restarts, redeployments and host reboots. The existing
  cleanup of client records of other keys at server start still applies and includes the erasure
  of FR-8.
- FR-4 Atomic limits: each limit check and the change it causes happen as one indivisible step.
  Concurrent requests can never exceed the per-client rate limit, the in-flight rule or the
  daily cap, and no counter update is lost. This holds even if two processes use the same
  database. A step either takes effect completely or not at all, also if the process is killed.
- FR-5 Client records: a client is stored only under its keyed pseudonym (spec 011), never as a
  raw IP address or IPv6 prefix. Expiry and deletion work as today and are two separate things:
  - **Expiry:** at the latest 60 seconds after the client's last command a record no longer
    counts for the limits; it may still be stored.
  - **Deletion:** an expired record is removed from the database at the next state change, at
    the latest at key expiry (midnight UTC), or after the server starts if it was not running.
    Leftover fragments of deleted records are erased as FR-8 says.

  A failed cleanup at key expiry or server start, including its erasure step, is logged and
  retried automatically, without any request, until it succeeds. Records of other or expired
  keys are removed as today.
- FR-6 Daily statistics history: for each UTC day with activity the database keeps the day, the
  number of AI calls counted against the daily cap, the tokens and the number of processed
  commands per result. Today's figures are those of the current day's entry; a new day starts at
  zero and leaves earlier days unchanged. The data of any single day and its results can be read
  back from the database on their own.
- FR-7 Retention: history covers the current UTC day and the 29 days before it. Older days are
  deleted automatically, at the latest at the first state change or server-start cleanup after
  they leave that range. The history holds no client identifier and nothing derived from one.
- FR-8 Erasure of deleted client data:
  - **Unreachable at once:** once a client record is deleted, its pseudonym and times can no
    longer be read through the app or the database (no query, answer or metrics returns them).
  - **Fragments:** fragments of deleted client data (pseudonym, times) may remain as unreachable
    leftovers in the files the database keeps until the next cleanup. They are not erased after
    every deletion.
  - **Erasure:** the cleanup at key expiry (midnight UTC) and at server start also compacts the
    database so that afterwards no pseudonym or time of any deleted client record can be found
    in any file the database keeps (main file, journal, temporary or similar files), including by
    searching the raw bytes. While the server runs, fragments therefore never outlive the key
    their pseudonyms belong to; those left while the server was stopped are erased when it starts.
  - **Failure:** if the compaction fails, the cleanup counts as failed (FR-5): it is logged
    without data content or pseudonyms and retried the same way. No new timer or trigger is
    added. Compaction never makes requests wait longer than today's maximum lock wait (NFR-6).
- FR-9 Old state file: no content of `state.json` is taken over. At server start, without
  waiting for a request, the app deletes `state.json`, its lock file and any leftover temporary
  copies from the state folder, whether readable or not. Files that are not part of the old
  store stay. If deleting fails, the app still starts, logs it (no file content) and tries again
  at the next start at the latest. Files recreated by a rollback are deleted the same way later.
- FR-10 Automatic setup and upgrade: a missing database is created automatically; an older
  database structure is upgraded automatically before it is used, with no manual step and no
  loss of data. An upgrade takes effect completely or not at all; if it is interrupted or fails,
  the database stays usable by the release that wrote it, and the upgrade is retried later.
  Running it again changes nothing.
- FR-11 Rollback: after returning to the previous release (spec 013 FR-11), that release starts
  and works without deleting, editing or repairing the database. Every later release must keep
  its database changes compatible with the release immediately before it. After rolling forward
  again, the stored history is still there.
- FR-12 Failure handling: if the database cannot be opened, read or written, is damaged, has an
  unusable structure or stays busy too long, the app still starts and serves pages; commands and
  metrics answer with the existing `error` result within today's time budget, and no command
  reaches the AI without a successful limit check. A damaged database is never silently deleted,
  replaced or repaired. The log names the failure without data content or pseudonyms.
- FR-13 Deployment: releases are deployed by the existing procedure (spec 013) with no manual
  database step and no new required configuration. The database lies outside the release
  folders, is readable only by the service account and is not reachable from the web; the
  post-deployment verification checks the latter.
- FR-14 Documentation: README, `.env.example` and the production runbook describe what is stored,
  where and for how long (including when client records are deleted and their fragments erased,
  as in FR-5 and FR-8), the one-time reset (see *Assumptions*), recovery from a damaged database,
  rollback, and that nothing is backed up.
- FR-15 Terms text: in the Terms tab ("What we process on the server", item about client records)
  the first sentence, which promises deletion within 60 seconds, is replaced by the following
  two sentences, confirmed by the user. The rest of the item (the pseudonym in the memory of the
  traffic overview, at most one hour) stays.
  - CZ: "Záznam klienta pro omezení počtu příkazů přestává platit nejpozději 60 sekund po jeho
    posledním příkazu. Při nejbližším dalším zpracování se odstraní z databáze a nejpozději o
    půlnoci UTC se z databázového souboru vymaže i jeho případný zbytek; pokud server v tu dobu
    neběží nebo se mazání nepodaří, stane se tak, jakmile to bude možné."
  - EN: "The client record used for the command limits expires at the latest 60 seconds after the
    client's last command. It is removed from the database at the next processing, and any
    remnant of it is erased from the database file at the latest at midnight UTC; if the server
    is not running then or the erasure fails, this happens as soon as possible."
- FR-16 Terms version: the terms version is raised to a new value (spec 012 FR-7), shown in the
  Terms tab, so the start-up notice appears again once to visitors who acknowledged the old one.
  All other terms and notice texts stay, and every statement in them about stored data is true
  after the change.

## Non-functional requirements

- NFR-1 Cost: free of charge; no new external service, paid component or external call.
- NFR-2 Localisation: the whole UI stays Czech and English; the changed terms sentence (FR-15)
  is required in both languages with the same meaning. No other user-visible text is added.
- NFR-3 Browsers: latest Chrome, Firefox, Safari and Edge; no browser-side change beyond the
  text and version of FR-15 and FR-16.
- NFR-4 Embedded: the database runs inside the app's process on the existing single server; no
  separate project, service or database server.
- NFR-5 Server limits: fits the runtime (Node 26) and the disk and memory budget of spec 013
  NFR-13, including the temporary extra disk space compaction needs (about the size of the
  database). Database size stays bounded however long the app runs and however much traffic it
  gets within the existing limits and retention.
- NFR-6 Performance: storage adds no delay noticeable next to a command, and waiting for storage,
  compaction included, never stalls other requests for longer than today's maximum lock wait
  (about 3 s). Compaction happens only at key expiry and server start, never per request.
- NFR-7 Privacy and security: spec 011 stays fully in force; no pseudonym, raw IP address or
  command text appears in history, logs or error messages; stored input cannot alter queries.
- NFR-8 Maintainability: the database structure is versioned and explicit, so that part 2 can
  read the history and add to it without rebuilding stored data.
- NFR-9 Testability: automated tests with simulated time, temporary storage and no external calls
  cover limit rules, concurrency, rollover, retention, cleanup and its retry, unreachability of
  deleted client data and its erasure at key expiry and start, old-file deletion, creation and
  upgrade, rollback compatibility, failure handling and the new terms version. The existing
  checks (lint, typecheck, tests, build, smoke) pass without being weakened.

## Acceptance criteria

- [ ] AC-1: Given a fresh state folder, when commands run, then the data is stored in the
  database there and no `state.json` is created. (FR-1, FR-10)
- [ ] AC-2: Given the same sequences of requests as today (success, each error result, rate
  limit, cooldown, busy, daily cap, spent AI quota), then responses and metrics answers equal
  those of the previous release, and repeated metrics reads leave the stored data unchanged.
  (FR-2)
- [ ] AC-3: Given stored counters, history and an AI block, when the server restarts, then they
  are still there, and client records made with the previous key are removed at start. (FR-3,
  FR-5)
- [ ] AC-4: Given many simultaneous requests from one client and from many clients, also from two
  processes on one database, then no more than the allowed number is admitted, the daily cap is
  not exceeded and every counted call and result is stored exactly once. (FR-4)
- [ ] AC-5: Given a process killed or a write failing in the middle of a state change, then
  afterwards the change is either complete or absent and the database is usable. (FR-4)
- [ ] AC-6: Given commands from known IPv4 and IPv6 test addresses, then no file in the state
  folder contains them or the IPv6 prefix; clients appear only as pseudonyms. (FR-5, NFR-7)
- [ ] AC-7: Given an expired client record (simulated time), then it no longer counts for the
  limits and is deleted at the next state change; with no traffic it is deleted at midnight UTC;
  after a stop it is deleted at server start. Given a cleanup at midnight or at start that fails,
  including a failing compaction, then it is logged without data content, retried without any
  request and succeeds once storage is available. (FR-5, FR-8)
- [ ] AC-8: Given activity on several simulated UTC days, then each day's AI calls, tokens and
  result counts can be read back separately and correctly, a new day starts at zero and metrics
  show only today. (FR-6)
- [ ] AC-9: Given simulated days 0 to 30 with activity, when a state change or start-up cleanup
  happens on day 30, then days 1 to 30 remain, day 0 is gone, and the history contains no
  client identifier. After a long gap only days within the range remain. (FR-7)
- [ ] AC-10: Given client records that have just been deleted on a state change, then no query or
  answer returns their pseudonyms or times. Given then the cleanup at key expiry (simulated), or
  a server start after a stop, when the raw bytes of all database files are searched, with the
  app still running and no further traffic, then no pseudonym or time of any deleted client
  record is found. The same holds after a failed cleanup has been retried successfully. No
  compaction is run per deletion or per request. (FR-8)
  The automated byte-search tests of a failed compaction (a lock held by another connection, a
  hot journal after a crash) were removed at the user's request; the retry after a failed
  cleanup is covered by the sweep job tests.
- [ ] AC-11: Given a state folder with `state.json` (valid, damaged or holding raw addresses of
  an old version), a lock file, temporary copies and an unrelated file, when the server starts,
  then all old-store files are gone before any request, the unrelated file stays and no old
  value appears in the database. (FR-9)
- [ ] AC-12: Given an old file that cannot be deleted, then the app starts and works, logs the
  failure without content and removes the file at a later start. (FR-9)
- [ ] AC-13: Given a database with an older structure and data, when the app starts to use it,
  then it is upgraded without manual action or data loss; a second start changes nothing; a
  failed or interrupted upgrade leaves the database as before and succeeds on retry. (FR-10)
- [ ] AC-14: Given a database written by the new release, when the previous release runs on it,
  then it works without any change to the files by hand, and after rolling forward the history
  is intact. For this first release, release 2.0.0 starts normally with empty counters.
  (FR-11)
- [ ] AC-15: Given a database that is damaged, unwritable, of an unusable structure or locked too
  long, then pages are served, commands and metrics answer `error` in time, the AI is not
  called, the file is not replaced and the log line has no data content. After the cause is
  removed the app works again, at the latest after a restart. (FR-12, NFR-6, NFR-7)
- [ ] AC-16: Given the existing deployment procedure, when the release is deployed on the host,
  then it passes verification with no manual database step or new variable; the database is
  outside the release folders, accessible only to the service account and not downloadable over
  the web. (FR-13)
- [ ] AC-17: Given README, `.env.example` and the runbook, then they cover every item of FR-14,
  no longer describe `state.json` as the current store and no longer claim that a client record
  disappears within 60 seconds. (FR-14)
- [ ] AC-18: Given the Czech and English Terms tab, then the item about client records starts
  with the two sentences of FR-15, followed by the unchanged one-hour sentence; no text promises
  deletion within 60 seconds or says a record is deleted at the next processing without the
  remnant; and each statement about stored data matches the behaviour. (FR-15, FR-16, NFR-2)
  The automated test of this criterion was removed at the user's request; it is checked manually.
- [ ] AC-19: Given a visitor who acknowledged the previous terms version, when the new release is
  opened, then the start-up notice appears, and after acknowledging it does not reappear on
  reload; the Terms tab shows the new version in both languages. (FR-16)
- [ ] AC-20: Given the change, then it adds no external service or call, no separate process or
  project, and no UI change beyond the terms sentence and version. (NFR-1, NFR-2, NFR-3, NFR-4)
- [ ] AC-21: Given a long simulated run (months, many clients), then the database size stays
  within the bound stated in the design, which fits the budget of spec 013, including the space
  for compaction. (NFR-5)
- [ ] AC-22: Given the design, then it shows how part 2 reads the history without changing stored
  data. (NFR-8)
- [ ] AC-23: Given the test suite, then it covers the items of NFR-9 and all existing checks
  pass. (NFR-9)
- [ ] AC-24: Given the cleanup at key expiry or start while requests arrive (simulated), then no
  request waits longer than the maximum lock wait because of the compaction. (NFR-6)

## Assumptions

- Czech Republic scope: an internal change with no place-related behaviour; commands about places
  outside the country are handled exactly as today.
- History is kept for 30 UTC days, today included (confirmed by the user).
- No backup, automatic or manual (confirmed by the user). Losing the database loses only
  counters, up to 30 days of statistics and short-lived client records (consistent with spec 013
  NFR-7).
- Only the figures listed in FR-6 are stored as history; latency and response time are not
  needed (confirmed by the user).
- The FR-15 wording, including the second sentence adjusted after the spike, is confirmed by the
  user (Czech and English).
- A record expires within 60 s of the last command because the cooldown (10 s from the end of
  processing) and the in-flight mark (9 s) end within that time today. A refused command that is
  not counted as a hit does not prolong the record.
- "The next processing" in the terms means the next change of the stored state; reading metrics
  is not one. Older expired hits inside a record that is still live may stay until a later change.
- Fragments are acceptable until the cleanup because a pseudonym is valid only until its key is
  destroyed at midnight UTC and cannot be linked to an IP address afterwards, the database files
  are readable only by the service account (FR-13), and no new timer or trigger is wanted.
- The database is small (30 days of daily totals and short-lived client records), so compacting
  it once a day and at each start is a short rewrite; it needs a little temporary disk space.
- The start-up notice texts need no change: they do not mention the 60 seconds. The same holds
  for the other items about the IP address, the key and user rights.
- The new terms version follows the existing date form; the developer sets it.
- Spec 012 is not edited; FR-15 supersedes its draft sentence about client records.
- The history holds the same daily totals the terms already name and no personal data, so the
  terms need no statement about the 30 days.
- Proposed technology, a constraint for the architect to verify: SQLite through the built-in
  `node:sqlite`, no ORM. The listed tables are design input only. If it proves unsuitable, the
  architect asks the user before choosing otherwise.
- One-time reset at the first deployment, accepted as the consequence of no migration: today's AI
  call count, tokens, result counts, client limits and any AI block start empty. The daily cap
  may thus be exceeded on that day by what was already used; the provider's own limits remain.
- A rollback to 2.0.0 and back uses separate stores: counts collected during the rollback are not
  taken over into the database.
- History begins with the first start of this release. Days without activity may be missing; part
  2 decides how to show them.
- A damaged database is recovered by the owner by hand (as for a damaged state file today).
- The developer bumps the minor version, updates README and the deployment files and runbook; the
  architect updates `docs/architecture.md`.

## Open questions / risks

- Risk: while the server is stopped, or the storage or the compaction keeps failing, fragments
  and expired client records stay in the file; they are erased at the next successful cleanup.
  Their pseudonyms are already unlinkable, because the key lives only in memory. Accepted.
- Risk: while release 2.0.0 runs after a rollback it ignores the database, so expired client
  records and fragments stay untouched in it until the newer release starts again and cleans
  up. Accepted.
- Risk: on an idle server an expired record stays stored until midnight UTC, longer if the server
  is stopped or the storage fails. Accepted; the terms say so.
- Risk: a rollback to 2.0.0 brings back the old terms text with the 60 second promise, which is
  again not accurate on an idle server. Its older terms version also makes the notice appear
  again, as it does after rolling forward.
- Risk: compaction rewrites the whole database file at least once a day and at every start and
  needs temporary free space of about its size. With a small database this is cheap, but the
  architect must keep it within the disk budget (NFR-5) and the wait limit (NFR-6).
- Risk: erasure covers the database files only, not freed blocks of the file system, provider
  snapshots or copies made by the owner.
- Risk: the terms remain a draft and no legal advice (spec 012).
- Risk: `node:sqlite` maturity in Node 26 (stability status, warnings, synchronous access
  blocking the single process) must be checked by the architect.
- Risk: FR-11 limits later schema changes (e.g. renaming or removing needs two releases).
- Risk: with history in it, deleting a damaged database now loses more than before.
- Risk: a release that fails its health check after deleting the old file leaves the restored
  previous release with empty counters. Accepted as part of the one-time reset.
- Follow-up: part 2 (history in the Metrics tab, new endpoint, charts); later, possibly, the
  error log and Docker.
- Recommendation: **architect**. The work introduces a database and data model, replaces the
  server state storage, defines schema upgrades and rollback rules and touches privacy, terms,
  deployment and tests across several parts of the app.
