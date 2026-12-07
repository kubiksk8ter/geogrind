import { describe, expect, it } from "vitest";
import {
  type AdmissionInput,
  aiBlockEnd,
  decideAdmission,
  decideHit,
  nextUtcMidnight,
  RATE_LIMIT_MAX,
} from "./rules";

const NOW = Date.UTC(2026, 10, 9, 12);
const MIDNIGHT = Date.UTC(2026, 10, 10);

describe("decideHit", () => {
  it("allows up to the limit", () => {
    expect(decideHit({ count: RATE_LIMIT_MAX - 1, oldest: NOW }, NOW)).toEqual({
      kind: "allowed",
    });
  });

  it("AC-13: limits at the limit until the oldest hit leaves the window", () => {
    expect(
      decideHit({ count: RATE_LIMIT_MAX, oldest: NOW - 15_500 }, NOW),
    ).toEqual({ kind: "limited", retryAfterSeconds: 45 });
  });
});

describe("decideAdmission", () => {
  const input = (overrides: Partial<AdmissionInput> = {}): AdmissionInput => ({
    limits: {},
    aiBlockedUntil: null,
    aiCalls: 0,
    dailyCap: 3,
    now: NOW,
    ...overrides,
  });

  it("admits a client without limits below the cap", () => {
    expect(decideAdmission(input())).toEqual({ kind: "admitted" });
  });

  it("AC-12: a cooldown comes first and rounds the wait up", () => {
    expect(
      decideAdmission(
        input({
          limits: { cooldownUntil: NOW + 1_200, inflightUntil: NOW + 5_000 },
          aiBlockedUntil: NOW + 60_000,
        }),
      ),
    ).toEqual({ kind: "wait", retryAfterSeconds: 2 });
  });

  it("AC-29: an in-flight request makes the client busy", () => {
    expect(
      decideAdmission(input({ limits: { inflightUntil: NOW + 9_000 } })),
    ).toEqual({ kind: "busy", retryAfterSeconds: 9 });
  });

  it("AC-18: a blocked AI rests until the block ends", () => {
    expect(
      decideAdmission(input({ aiBlockedUntil: NOW + 120_000, aiCalls: 3 })),
    ).toEqual({ kind: "ai_resting", resetAt: NOW + 120_000 });
  });

  it("AC-18: a reached cap rests until the next UTC midnight", () => {
    expect(decideAdmission(input({ aiCalls: 3 }))).toEqual({
      kind: "ai_resting",
      resetAt: MIDNIGHT,
    });
  });
});

describe("aiBlockEnd", () => {
  it("uses the retry time", () => {
    expect(aiBlockEnd(NOW, { retryAfterSeconds: 120 })).toBe(NOW + 120_000);
  });

  it("lasts until midnight without a retry time and never longer", () => {
    expect(aiBlockEnd(NOW, {})).toBe(MIDNIGHT);
    expect(aiBlockEnd(NOW, { retryAfterSeconds: 86_400 })).toBe(MIDNIGHT);
  });
});

describe("nextUtcMidnight", () => {
  it("is the start of the next UTC day", () => {
    expect(nextUtcMidnight(NOW)).toBe(MIDNIGHT);
    expect(nextUtcMidnight(MIDNIGHT)).toBe(Date.UTC(2026, 10, 11));
  });
});
