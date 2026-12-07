export const RATE_LIMIT_MAX = 10;
export const RATE_LIMIT_WINDOW_MS = 60_000;
export const COOLDOWN_MS = 10_000;
/** Time one request may take on the server; the browser gives up slightly later (10 s). */
export const REQUEST_BUDGET_MS = 9_000;

export type RateLimitDecision =
  | { kind: "allowed" }
  | { kind: "limited"; retryAfterSeconds: number };

export type Admission =
  | { kind: "admitted" }
  | { kind: "wait"; retryAfterSeconds: number }
  | { kind: "busy"; retryAfterSeconds: number }
  | { kind: "ai_resting"; resetAt: number };

export interface SpentQuota {
  retryAfterSeconds?: number;
}

const secondsUntil = (target: number, now: number) =>
  Math.max(1, Math.ceil((target - now) / 1000));

export function nextUtcMidnight(now: number): number {
  const date = new Date(now);
  return Date.UTC(
    date.getUTCFullYear(),
    date.getUTCMonth(),
    date.getUTCDate() + 1,
  );
}

/** Decides on a request that passed the guard, from the client's hits within the window. */
export function decideHit(
  hits: { count: number; oldest: number | null },
  now: number,
): RateLimitDecision {
  if (hits.count < RATE_LIMIT_MAX || hits.oldest === null) {
    return { kind: "allowed" };
  }
  return {
    kind: "limited",
    retryAfterSeconds: secondsUntil(hits.oldest + RATE_LIMIT_WINDOW_MS, now),
  };
}

export interface AdmissionInput {
  /** The client's cooldown and in-flight mark, each only while it lasts. */
  limits: { cooldownUntil?: number; inflightUntil?: number };
  aiBlockedUntil: number | null;
  /** AI calls of the current day counted against the cap. */
  aiCalls: number;
  dailyCap: number;
  now: number;
}

/** Decides whether the AI may be called; the caller counts the call and marks the request. */
export function decideAdmission({
  limits,
  aiBlockedUntil,
  aiCalls,
  dailyCap,
  now,
}: AdmissionInput): Admission {
  if (limits.cooldownUntil !== undefined) {
    return {
      kind: "wait",
      retryAfterSeconds: secondsUntil(limits.cooldownUntil, now),
    };
  }
  if (limits.inflightUntil !== undefined) {
    return {
      kind: "busy",
      retryAfterSeconds: secondsUntil(limits.inflightUntil, now),
    };
  }
  if (aiBlockedUntil !== null) {
    return { kind: "ai_resting", resetAt: aiBlockedUntil };
  }
  if (aiCalls >= dailyCap) {
    return { kind: "ai_resting", resetAt: nextUtcMidnight(now) };
  }
  return { kind: "admitted" };
}

/** How long a spent AI quota blocks the AI for everyone: its retry time, at most until midnight. */
export function aiBlockEnd(now: number, spentQuota: SpentQuota): number {
  const midnight = nextUtcMidnight(now);
  const requested =
    spentQuota.retryAfterSeconds === undefined
      ? midnight
      : now + spentQuota.retryAfterSeconds * 1000;
  return Math.min(requested, midnight);
}
