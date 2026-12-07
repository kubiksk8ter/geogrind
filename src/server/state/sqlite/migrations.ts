/**
 * Ordered schema steps; step `i` upgrades the database from version `i` to `i + 1`
 * (`PRAGMA user_version`). Steps are fixed SQL and additive only, so the release before
 * keeps working on a database a later release has upgraded:
 *
 * - add only tables, or columns that are nullable or have a default;
 * - name the columns in every statement, never `SELECT *` or `INSERT` without a column list;
 * - upsert, never `INSERT OR REPLACE` (a replace deletes the row, so values in columns a later
 *   release added would be lost);
 * - ignore and keep unknown result names and `app_state` keys;
 * - renaming or removing anything takes two releases.
 *
 * `CREATE TABLE` has no `IF NOT EXISTS` on purpose: a step that finds its table already there
 * fails, so an unexpected structure is reported instead of being used.
 */
export const MIGRATIONS: readonly string[] = [
  `
  CREATE TABLE client (
    id TEXT PRIMARY KEY,
    key_id TEXT NOT NULL,
    cooldown_until INTEGER,
    inflight_until INTEGER
  ) STRICT, WITHOUT ROWID;
  CREATE TABLE client_hit (
    id INTEGER PRIMARY KEY,
    at INTEGER NOT NULL,
    client_id TEXT NOT NULL REFERENCES client(id) ON DELETE CASCADE
  ) STRICT;
  CREATE INDEX client_hit_client ON client_hit (client_id, at);
  CREATE INDEX client_hit_at ON client_hit (at);
  CREATE TABLE daily_stats (
    day TEXT PRIMARY KEY,
    ai_calls INTEGER NOT NULL DEFAULT 0,
    tokens INTEGER NOT NULL DEFAULT 0
  ) STRICT, WITHOUT ROWID;
  CREATE TABLE daily_result (
    day TEXT NOT NULL REFERENCES daily_stats(day) ON DELETE CASCADE,
    result TEXT NOT NULL,
    count INTEGER NOT NULL,
    PRIMARY KEY (day, result)
  ) STRICT, WITHOUT ROWID;
  CREATE TABLE app_state (
    key TEXT PRIMARY KEY,
    value INTEGER NOT NULL
  ) STRICT, WITHOUT ROWID;
  `,
];
