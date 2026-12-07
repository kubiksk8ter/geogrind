import "server-only";
import type { DatabaseSync } from "node:sqlite";
import * as v from "valibot";
import {
  noResults,
  RESULT_KEYS,
  type ResultKey,
} from "@/shared/metricsContract";
import { dayOf, oldestKeptDay } from "../../days";
import type { DailyStats, StatsRepository } from "../../stateDatabase";
import { StateUnavailableError } from "../../types";
import { integer, parseRow } from "../rows";

const AI_BLOCKED_UNTIL = "ai_blocked_until";

const newestDayRow = v.object({ day: v.nullable(v.string()) });
const dayRow = v.object({ ai_calls: integer, tokens: integer });
const resultRow = v.object({ result: v.string(), count: integer });
const valueRow = v.object({ value: integer });

const isResultKey = (name: string): name is ResultKey =>
  RESULT_KEYS.some((key) => key === name);

export class SqliteStatsRepository implements StatsRepository {
  constructor(private readonly db: DatabaseSync) {}

  currentDay(now: number): string {
    const today = dayOf(now);
    const row = this.db
      .prepare("SELECT max(day) AS day FROM daily_stats")
      .get();
    const { day: newest } = parseRow(newestDayRow, row);
    return newest !== null && newest > today ? newest : today;
  }

  getCurrentDayData(now: number): DailyStats {
    const day = this.currentDay(now);
    const row = this.db
      .prepare("SELECT ai_calls, tokens FROM daily_stats WHERE day = ?")
      .get(day);
    const results = noResults();
    if (row === undefined) return { day, count: 0, tokens: 0, results };
    const { ai_calls, tokens } = parseRow(dayRow, row);

    const rows = this.db
      .prepare("SELECT result, count FROM daily_result WHERE day = ?")
      .all(day);
    for (const resultData of rows) {
      const { result, count } = parseRow(resultRow, resultData);
      // A result name of a later release is kept in the database but not shown (spec 017 FR-11).
      if (isResultKey(result)) results[result] = count;
    }
    return { day, count: ai_calls, tokens, results };
  }

  incrementAiCalls(day: string): void {
    this.db
      .prepare(
        `INSERT INTO daily_stats (day, ai_calls) VALUES (?, 1)
         ON CONFLICT (day) DO UPDATE SET ai_calls = ai_calls + 1`,
      )
      .run(day);
  }

  addTokens(day: string, tokens: number): void {
    if (!v.is(integer, tokens)) {
      throw new StateUnavailableError("Invalid token count");
    }
    this.db
      .prepare(
        `INSERT INTO daily_stats (day, tokens) VALUES (?, ?)
         ON CONFLICT (day) DO UPDATE SET tokens = tokens + excluded.tokens`,
      )
      .run(day, tokens);
  }

  incrementResult(day: string, result: ResultKey): void {
    this.db
      .prepare(
        "INSERT INTO daily_stats (day) VALUES (?) ON CONFLICT (day) DO NOTHING",
      )
      .run(day);
    this.db
      .prepare(
        `INSERT INTO daily_result (day, result, count) VALUES (?, ?, 1)
         ON CONFLICT (day, result) DO UPDATE SET count = count + 1`,
      )
      .run(day, result);
  }

  getAiBlockedUntil(now: number): number | null {
    const row = this.db
      .prepare("SELECT value FROM app_state WHERE key = ?")
      .get(AI_BLOCKED_UNTIL);
    if (row === undefined) return null;
    const { value } = parseRow(valueRow, row);
    return value > now ? value : null;
  }

  blockAiUntil(until: number): void {
    this.db
      .prepare(
        `INSERT INTO app_state (key, value) VALUES (?, ?)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
      )
      .run(AI_BLOCKED_UNTIL, until);
  }

  deleteExpired(now: number): void {
    this.db
      .prepare("DELETE FROM app_state WHERE key = ? AND value <= ?")
      .run(AI_BLOCKED_UNTIL, now);
    this.db
      .prepare("DELETE FROM daily_stats WHERE day < ?")
      .run(oldestKeptDay(this.currentDay(now)));
  }
}
