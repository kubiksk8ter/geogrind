import {
  type Admission,
  aiBlockEnd,
  COOLDOWN_MS,
  decideAdmission,
  decideHit,
  RATE_LIMIT_WINDOW_MS,
  type RateLimitDecision,
  REQUEST_BUDGET_MS,
  type SpentQuota,
} from "./rules";
import type { StateDatabase } from "./stateDatabase";
import type { Clock } from "./types";

/** Cooldown, rate limit and daily cap; each operation is one transaction on the state database. */
export class CommandLimits {
  constructor(
    private readonly database: StateDatabase,
    private readonly clock: Clock,
    private readonly dailyCap: number,
  ) {}

  /** Counts a request that passed the guard; a refused request is not counted again. */
  recordHit(clientId: string): Promise<RateLimitDecision> {
    return this.database.transact(({ clients }) => {
      const now = this.clock.now();
      const decision = decideHit(
        clients.getHitsSince(clientId, now - RATE_LIMIT_WINDOW_MS),
        now,
      );
      if (decision.kind === "allowed") clients.addHit(clientId, now);
      return decision;
    });
  }

  /** Admitting counts the call against the daily cap and marks the request as in flight. */
  admit(clientId: string): Promise<Admission> {
    return this.database.transact(({ clients, stats }) => {
      const now = this.clock.now();
      const today = stats.getCurrentDayData(now);
      const admission = decideAdmission({
        limits: clients.getLiveLimits(clientId, now),
        aiBlockedUntil: stats.getAiBlockedUntil(now),
        aiCalls: today.count,
        dailyCap: this.dailyCap,
        now,
      });
      if (admission.kind === "admitted") {
        stats.incrementAiCalls(today.day);
        clients.startInflight(clientId, now + REQUEST_BUDGET_MS);
      }
      return admission;
    });
  }

  /** An admitted command that was processed, however it ended, starts the cooldown; returns it for the browser. */
  complete(clientId: string): Promise<{ cooldownSeconds: number }> {
    return this.database.transact(({ clients }) => {
      clients.completeWithCooldown(clientId, this.clock.now() + COOLDOWN_MS);
      return { cooldownSeconds: COOLDOWN_MS / 1000 };
    });
  }

  /** Ends the in-flight mark without a cooldown; a spent AI quota additionally blocks the AI. */
  release(
    clientId: string,
    spentQuota?: SpentQuota,
  ): Promise<{ aiBlockedUntil?: number }> {
    return this.database.transact(({ clients, stats }) => {
      clients.clearInflight(clientId);
      if (!spentQuota) return {};
      const aiBlockedUntil = aiBlockEnd(this.clock.now(), spentQuota);
      stats.blockAiUntil(aiBlockedUntil);
      return { aiBlockedUntil };
    });
  }
}
