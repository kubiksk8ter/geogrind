import type { ResultKey } from "@/shared/metricsContract";
import type { ResultCounts } from "./types";

/**
 * The server state: client limit records, daily statistics and the AI block. Every method
 * throws StateUnavailableError on any storage problem.
 */
export interface StateDatabase {
  /**
   * Runs `fn` in one transaction; `fn` must be synchronous and may run again after a retry (a
   * busy `COMMIT` repeats the whole attempt), so it may only use the repositories and the clock:
   * no logging, in-memory counters or other effects outside the database.
   */
  transact<T>(fn: (tx: StateTransaction) => T): Promise<T>;
  /** Runs `fn` on read-only views; nothing stored changes. */
  read<T>(fn: (tx: StateReader) => T): Promise<T>;
  /** Erases fragments of deleted data from the files (`VACUUM`); for the cleanup only. */
  compact(): Promise<void>;
}

export interface StateTransaction {
  clients: ClientRepository;
  stats: StatsRepository;
}

/**
 * Views of the two repositories without any write. Reads are not purged of rows of expired keys
 * (only writes are), so every read of client records must filter by the live key, as
 * `getInflightCount` does.
 */
export interface StateReader {
  clients: Pick<ClientRepository, "getInflightCount">;
  stats: Pick<StatsRepository, "getCurrentDayData">;
}

/** Client limit records; a client id must be a pseudonym (spec 011), anything else is rejected. */
export interface ClientRepository {
  /** Hits after `since`, and the time of the oldest of them. */
  getHitsSince(
    clientId: string,
    since: number,
  ): { count: number; oldest: number | null };
  /** Creates the client if it does not exist. */
  addHit(clientId: string, at: number): void;
  /** Cooldown and in-flight mark, each only while it lasts. */
  getLiveLimits(
    clientId: string,
    now: number,
  ): { cooldownUntil?: number; inflightUntil?: number };
  startInflight(clientId: string, until: number): void;
  clearInflight(clientId: string): void;
  /** Starts the cooldown and ends the in-flight mark. */
  completeWithCooldown(clientId: string, until: number): void;
  /** Clients of the live key whose in-flight mark lasts; 0 without a live key. */
  getInflightCount(now: number, validKeyId: string | null): number;
  /** Deletes expired hits, then clients with no live hit, cooldown or in-flight mark. */
  deleteExpired(now: number): void;
  /** Deletes the clients of every other key; every client when `validKeyId` is null. */
  deleteOtherKeys(validKeyId: string | null): void;
}

export interface DailyStats {
  /** UTC day "YYYY-MM-DD". */
  day: string;
  /** AI calls counted against the daily cap. */
  count: number;
  tokens: number;
  results: ResultCounts;
}

export interface StatsRepository {
  /** The newer of the day of `now` and the newest stored day, so a finished day stays as it is. */
  currentDay(now: number): string;
  /** The figures of the current day; zeros when it has none yet. */
  getCurrentDayData(now: number): DailyStats;
  incrementAiCalls(day: string): void;
  addTokens(day: string, tokens: number): void;
  incrementResult(day: string, result: ResultKey): void;
  /** The end of the AI block while it lasts. */
  getAiBlockedUntil(now: number): number | null;
  blockAiUntil(until: number): void;
  /** Deletes an expired AI block and the days older than the history keeps. */
  deleteExpired(now: number): void;
}
