import "server-only";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type {
  StateDatabase,
  StateReader,
  StateTransaction,
} from "../stateDatabase";
import { StateUnavailableError } from "../types";
import { compact, openConnection, rollbackIfOpen } from "./connection";
import { MIGRATIONS } from "./migrations";
import { SqliteClientRepository } from "./repositories/clientRepository";
import { SqliteStatsRepository } from "./repositories/statsRepository";
import { isBusy, sqliteErrorCode } from "./rows";

export const DATABASE_FILE = "geogrind.db";

export interface SqliteStateDatabaseOptions {
  /** The state folder; created when missing. */
  directory: string;
  /** Receives one line per failed operation: fixed text and SQLite's numeric code only. */
  log(line: string): void;
  /** How long a busy database is tried again before the operation fails. */
  lockWaitMs?: number;
  retryMs?: number;
  /** Schema steps; tests supply others. */
  migrations?: readonly string[];
}

const DEFAULT_LOCK_WAIT_MS = 3_000;
const DEFAULT_RETRY_MS = 25;

const sleep = (milliseconds: number) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

function transactionOf(db: DatabaseSync): StateTransaction {
  return {
    clients: new SqliteClientRepository(db),
    stats: new SqliteStatsRepository(db),
  };
}

/** Only the reading methods, so nothing reached through a reader can write. */
function readerOf(db: DatabaseSync): StateReader {
  const { clients, stats } = transactionOf(db);
  return {
    clients: {
      getInflightCount: (now, validKeyId) =>
        clients.getInflightCount(now, validKeyId),
    },
    stats: { getCurrentDayData: (now) => stats.getCurrentDayData(now) },
  };
}

function describeFailure(error: unknown, busy: boolean): string {
  if (busy) return "busy past the lock wait";
  // Messages of this module's own errors are fixed texts without data.
  if (error instanceof StateUnavailableError) return error.message;
  return sqliteErrorCode(error) === null
    ? "operation failed"
    : "database error";
}

/**
 * The state in one SQLite file. Every operation opens its own connection, so a file the owner
 * replaced is picked up at once. SQLite's busy timeout would block the event loop, so a busy
 * database is tried again after an asynchronous pause until the lock wait has passed.
 */
export class SqliteStateDatabase implements StateDatabase {
  private readonly file: string;
  private readonly lockWaitMs: number;
  private readonly retryMs: number;
  private readonly migrations: readonly string[];

  constructor(private readonly options: SqliteStateDatabaseOptions) {
    this.file = join(options.directory, DATABASE_FILE);
    this.lockWaitMs = options.lockWaitMs ?? DEFAULT_LOCK_WAIT_MS;
    this.retryMs = options.retryMs ?? DEFAULT_RETRY_MS;
    this.migrations = options.migrations ?? MIGRATIONS;
  }

  transact<T>(fn: (tx: StateTransaction) => T): Promise<T> {
    return this.run((db) => {
      db.exec("BEGIN IMMEDIATE");
      const result = fn(transactionOf(db));
      db.exec("COMMIT");
      return result;
    });
  }

  read<T>(fn: (tx: StateReader) => T): Promise<T> {
    return this.run((db) => {
      db.exec("PRAGMA query_only = ON");
      db.exec("BEGIN");
      const result = fn(readerOf(db));
      db.exec("COMMIT");
      return result;
    });
  }

  /** `VACUUM` needs the exclusive lock and no open transaction, so it is an operation of its own. */
  compact(): Promise<void> {
    return this.retrying(() => compact(this.file, this.migrations));
  }

  private run<T>(work: (db: DatabaseSync) => T): Promise<T> {
    return this.retrying(() => this.once(work));
  }

  private async retrying<T>(attempt: () => T): Promise<T> {
    const deadline = performance.now() + this.lockWaitMs;
    try {
      await mkdir(this.options.directory, { recursive: true });
    } catch (error) {
      throw this.unavailable(error, false);
    }
    for (;;) {
      try {
        return attempt();
      } catch (error) {
        const busy = isBusy(error);
        if (!busy || performance.now() >= deadline) {
          throw this.unavailable(error, busy);
        }
        await sleep(this.retryMs);
      }
    }
  }

  private once<T>(work: (db: DatabaseSync) => T): T {
    const db = openConnection(this.file, this.migrations);
    try {
      return work(db);
    } catch (error) {
      try {
        rollbackIfOpen(db);
      } catch {
        // Closing the connection below rolls back as well.
      }
      throw error;
    } finally {
      db.close();
    }
  }

  private unavailable(error: unknown, busy: boolean): StateUnavailableError {
    const code = sqliteErrorCode(error);
    this.options.log(
      `${describeFailure(error, busy)}${code === null ? "" : ` (code ${code})`}`,
    );
    return error instanceof StateUnavailableError
      ? error
      : new StateUnavailableError("State storage failed", { cause: error });
  }
}
