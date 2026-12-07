import type { AppMetrics, MetricsSnapshot } from "@/shared/metricsContract";
import { nextUtcMidnight } from "../state/rules";
import type { DailyStats } from "../state/stateDatabase";
import type { AiFigures } from "./ai/aiFigures";
import type { WindowSummary } from "./app/commandWindow";

export interface SnapshotInput {
  /** The figures of the current UTC day. */
  today: DailyStats;
  /** Commands whose in-flight mark still lasts: they are being processed right now. */
  inProgress: number;
  figures: ReturnType<AiFigures["current"]>;
  window: WindowSummary;
  nominatim: boolean | null;
  model: string;
  dailyCap: number;
  now: number;
}

export function buildSnapshot({
  today,
  inProgress,
  figures,
  window,
  nominatim,
  model,
  dailyCap,
  now,
}: SnapshotInput): MetricsSnapshot {
  const app: AppMetrics = {
    results: today.results,
    window: window.window,
    load: { ...window.load, inProgress },
    latency: window.latency,
    services: { nominatim },
  };
  return {
    serverNow: now,
    ai: {
      model,
      dailyCap: {
        used: today.count,
        cap: dailyCap,
        resetsAt: nextUtcMidnight(now),
      },
      dailyTokens: today.tokens,
      lastRequest: figures.lastRequest,
      limits: figures.limits,
    },
    app,
  };
}
