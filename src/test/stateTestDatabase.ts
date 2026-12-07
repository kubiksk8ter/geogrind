import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ClientScopedStateDatabase } from "@/server/privacy/clientScopedStateDatabase";
import {
  DATABASE_FILE,
  SqliteStateDatabase,
  type SqliteStateDatabaseOptions,
} from "@/server/state/sqlite/sqliteStateDatabase";
import type { Clock } from "@/server/state/types";

/** A fresh state folder in the system's temporary folder (test helper). */
export function createStateFolder() {
  const directory = mkdtempSync(join(tmpdir(), "geogrind-state-"));
  return {
    directory,
    file: join(directory, DATABASE_FILE),
    remove: () => rmSync(directory, { recursive: true, force: true }),
    removeEntry: (name: string) =>
      rmSync(join(directory, name), { recursive: true, force: true }),
  };
}

/** The real database on `directory`, with a short lock wait and its log lines collected. */
export function createTestDatabase(
  directory: string,
  options: Partial<SqliteStateDatabaseOptions> = {},
) {
  const logLines: string[] = [];
  const database = new SqliteStateDatabase({
    directory,
    log: (line) => logLines.push(line),
    lockWaitMs: 300,
    retryMs: 5,
    ...options,
  });
  return { database, logLines };
}

/** The real database as the app uses it: live key only, housekeeping before every write. */
export function createScopedTestDatabase(
  directory: string,
  validKeyId: () => string | null,
  clock: Clock,
) {
  const { database, logLines } = createTestDatabase(directory);
  return {
    database: new ClientScopedStateDatabase(database, validKeyId, clock),
    logLines,
  };
}

export interface StoredClient {
  id: string;
  cooldownUntil: number | null;
  inflightUntil: number | null;
  hits: number[];
}

/** The client records as stored, read past the app's code (test helper). */
export function storedClients(file: string): StoredClient[] {
  if (!existsSync(file)) return [];
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const clients = db
      .prepare(
        "SELECT id, cooldown_until, inflight_until FROM client ORDER BY id",
      )
      .all();
    const hits = db.prepare(
      "SELECT at FROM client_hit WHERE client_id = ? ORDER BY at",
    );
    return clients.map((row) => ({
      id: String(row.id),
      cooldownUntil:
        row.cooldown_until === null ? null : Number(row.cooldown_until),
      inflightUntil:
        row.inflight_until === null ? null : Number(row.inflight_until),
      hits: hits.all(row.id ?? null).map((hit) => Number(hit.at)),
    }));
  } finally {
    db.close();
  }
}

export interface StoredDay {
  day: string;
  count: number;
  tokens: number;
  /** Only the results that have a row; none means zero. */
  results: Record<string, number>;
}

/** The days of the statistics history as stored, oldest first, read past the app's code (test helper). */
export function storedDays(file: string): StoredDay[] {
  if (!existsSync(file)) return [];
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const days = db
      .prepare("SELECT day, ai_calls, tokens FROM daily_stats ORDER BY day")
      .all();
    const results = db.prepare(
      "SELECT result, count FROM daily_result WHERE day = ?",
    );
    return days.map((row) => ({
      day: String(row.day),
      count: Number(row.ai_calls),
      tokens: Number(row.tokens),
      results: Object.fromEntries(
        results
          .all(row.day ?? null)
          .map((result) => [String(result.result), Number(result.count)]),
      ),
    }));
  } finally {
    db.close();
  }
}

/** Every row of the tables, read past the app's code (test helper). */
export function storedRows(file: string, tables: readonly string[]): unknown[] {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return tables.flatMap((table) =>
      db.prepare(`SELECT * FROM "${table}"`).all(),
    );
  } finally {
    db.close();
  }
}

/** Runs fixed SQL on the database file past the app's code, e.g. to prepare a broken state. */
export function execOnFile(file: string, sql: string): void {
  const db = new DatabaseSync(file);
  try {
    db.exec(sql);
  } finally {
    db.close();
  }
}
