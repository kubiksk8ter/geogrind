import "server-only";
import { DatabaseSync } from "node:sqlite";
import * as v from "valibot";
import { StateUnavailableError } from "../types";

/**
 * Settings every connection needs, with the value SQLite reports back once they are in force.
 * A rollback journal (not WAL) disappears at commit and `temp_store=MEMORY` keeps the work copy
 * of `VACUUM` out of files, so `compact` leaves no old page anywhere (spec 017 FR-8).
 * `secure_delete` only zeroes freed cells and pages between cleanups; SQLite still leaves
 * fragments of deleted index cells in pages it rebuilds, which only `compact` erases.
 */
const REQUIRED_PRAGMAS = [
  { name: "journal_mode", set: "DELETE", reads: "delete" },
  { name: "secure_delete", set: "ON", reads: 1 },
  { name: "foreign_keys", set: "ON", reads: 1 },
  { name: "temp_store", set: "MEMORY", reads: 2 },
  { name: "synchronous", set: "EXTRA", reads: 3 },
] as const;

const userVersionRow = v.object({
  user_version: v.pipe(v.number(), v.safeInteger(), v.minValue(0)),
});

function readPragma(db: DatabaseSync, name: string): unknown {
  const row = db.prepare(`PRAGMA ${name}`).get();
  return row === undefined ? undefined : Object.values(row)[0];
}

function applyRequiredPragmas(db: DatabaseSync): void {
  for (const { name, set, reads } of REQUIRED_PRAGMAS) {
    db.exec(`PRAGMA ${name} = ${set}`);
    if (readPragma(db, name) !== reads) {
      throw new StateUnavailableError(`Database setting ${name} not in force`);
    }
  }
}

function userVersion(db: DatabaseSync): number {
  const row = v.safeParse(
    userVersionRow,
    db.prepare("PRAGMA user_version").get(),
  );
  if (!row.success)
    throw new StateUnavailableError("Database version unreadable");
  return row.output.user_version;
}

export function rollbackIfOpen(db: DatabaseSync): void {
  if (db.isTransaction) db.exec("ROLLBACK");
}

/**
 * Brings the structure up to the version of `migrations` in one transaction, so an interrupted
 * or failed upgrade leaves the database as it was. A newer database is used as it is.
 */
function migrate(db: DatabaseSync, migrations: readonly string[]): void {
  const target = migrations.length;
  if (userVersion(db) >= target) return;

  db.exec("BEGIN IMMEDIATE");
  try {
    // Another process may have upgraded it between the check above and the lock.
    const current = userVersion(db);
    if (current < target) {
      for (const step of migrations.slice(current)) db.exec(step);
      db.exec(`PRAGMA user_version = ${target}`);
    }
    db.exec("COMMIT");
  } catch (error) {
    rollbackIfOpen(db);
    throw error;
  }
}

/** Opens the database file with the required settings and an up-to-date structure. */
export function openConnection(
  file: string,
  migrations: readonly string[],
): DatabaseSync {
  // No SQLite busy timeout: it would block the event loop; callers wait asynchronously.
  const db = new DatabaseSync(file, {
    timeout: 0,
    enableForeignKeyConstraints: true,
  });
  try {
    applyRequiredPragmas(db);
    migrate(db, migrations);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

/**
 * Rebuilds the file from its live rows (`VACUUM`), erasing every fragment of deleted data. It
 * needs the exclusive lock, so it fails busy at once while another connection holds a lock;
 * a failure leaves the database as it was (rolled back now or at the next open).
 */
export function compact(file: string, migrations: readonly string[]): void {
  const db = openConnection(file, migrations);
  try {
    db.exec("VACUUM");
  } finally {
    db.close();
  }
}
