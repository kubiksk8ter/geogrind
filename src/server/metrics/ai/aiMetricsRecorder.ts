import type { AiAnswer } from "../../ai/aiAnswer";
import type { StateDatabase } from "../../state/stateDatabase";
import type { Clock } from "../../state/types";
import type { AiFigures } from "./aiFigures";

export interface AiMetricsRecorder {
  /** Never rejects: a failure is logged as a code and dropped. */
  record(answer: AiAnswer): Promise<void>;
}

export interface AiMetricsRecorderDeps {
  database: StateDatabase;
  figures: AiFigures;
  clock: Clock;
  /** Receives the error name only, never content. */
  log(code: string): void;
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "unknown";
}

export function createAiMetricsRecorder({
  database,
  figures,
  clock,
  log,
}: AiMetricsRecorderDeps): AiMetricsRecorder {
  return {
    async record(answer) {
      try {
        figures.update(answer);
        const total = answer.usage?.total;
        if (total === null || total === undefined) return;
        const now = clock.now();
        await database.transact(({ stats }) =>
          stats.addTokens(stats.currentDay(now), total),
        );
      } catch (error) {
        log(errorName(error));
      }
    },
  };
}
