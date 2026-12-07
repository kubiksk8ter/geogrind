import type { ResultKey } from "@/shared/metricsContract";
import type { StateDatabase } from "../../state/stateDatabase";
import type { Clock } from "../../state/types";
import type { CommandWindow } from "./commandWindow";

/** One processed command: its result and duration, no content. */
export interface CommandMeasurement {
  result: ResultKey;
  durationMs: number;
  /** The client's pseudonym from the keyring (never the raw id); null without a client address. */
  clientId: string | null;
}

/** Never throws: a failure is logged as a code and dropped. */
export type CommandMeasurementRecorder = (entry: CommandMeasurement) => void;

export interface CommandMeasurementDeps {
  window: CommandWindow;
  /** Opened per measurement, so a broken configuration is caught here, not in the command. */
  openDatabase(): StateDatabase;
  clock: Clock;
  /** Receives the error name only, never content. */
  log(code: string): void;
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "unknown";
}

export function createCommandMeasurement({
  window,
  openDatabase,
  clock,
  log,
}: CommandMeasurementDeps): CommandMeasurementRecorder {
  return (entry) => {
    try {
      window.record(entry);
      const now = clock.now();
      // Not awaited: collecting metrics never delays a command.
      openDatabase()
        .transact(({ stats }) =>
          stats.incrementResult(stats.currentDay(now), entry.result),
        )
        .catch((error: unknown) => log(errorName(error)));
    } catch (error) {
      log(errorName(error));
    }
  };
}
