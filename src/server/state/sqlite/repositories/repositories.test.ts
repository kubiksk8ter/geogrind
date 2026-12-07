// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { noResults } from "@/shared/metricsContract";
import {
  createStateFolder,
  createTestDatabase,
  storedClients,
  storedDays,
  storedRows,
} from "@/test/stateTestDatabase";
import { formatPseudonym } from "../../../privacy/pseudonym";
import { prune } from "../../prune";
import { RATE_LIMIT_WINDOW_MS } from "../../rules";
import type { StateTransaction } from "../../stateDatabase";
import { StateUnavailableError } from "../../types";
import type { SqliteStateDatabase } from "../sqliteStateDatabase";

const NOW = Date.UTC(2026, 10, 9, 12);
const DAY_MS = 86_400_000;
const LIVE = "liveKey0";
const OLD = "oldKey00";
const A = formatPseudonym(LIVE, "aaaaaaaaaaaaaaaa");
const B = formatPseudonym(LIVE, "bbbbbbbbbbbbbbbb");
const OLD_CLIENT = formatPseudonym(OLD, "cccccccccccccccc");

let folder: ReturnType<typeof createStateFolder>;
let database: SqliteStateDatabase;

beforeEach(() => {
  folder = createStateFolder();
  database = createTestDatabase(folder.directory).database;
});
afterEach(() => folder.remove());

const write = <T>(fn: (tx: StateTransaction) => T) => database.transact(fn);

describe("ClientRepository", () => {
  it("reports cooldown and in-flight mark only while they last", async () => {
    await write((tx) => tx.clients.startInflight(A, NOW + 9_000));
    expect(await write((tx) => tx.clients.getLiveLimits(A, NOW))).toEqual({
      inflightUntil: NOW + 9_000,
    });

    await write((tx) => tx.clients.completeWithCooldown(A, NOW + 10_000));
    expect(await write((tx) => tx.clients.getLiveLimits(A, NOW))).toEqual({
      cooldownUntil: NOW + 10_000,
    });
    expect(
      await write((tx) => tx.clients.getLiveLimits(A, NOW + 10_000)),
    ).toEqual({});
    expect(await write((tx) => tx.clients.getLiveLimits(B, NOW))).toEqual({});
  });

  it("clears an in-flight mark, also of an unknown client", async () => {
    await write((tx) => {
      tx.clients.startInflight(A, NOW + 9_000);
      tx.clients.clearInflight(A);
      tx.clients.clearInflight(B);
    });

    expect(storedClients(folder.file)).toEqual([
      { id: A, cooldownUntil: null, inflightUntil: null, hits: [] },
    ]);
  });

  it("counts in-flight commands of the live key only", async () => {
    await write((tx) => {
      tx.clients.startInflight(A, NOW + 9_000);
      tx.clients.startInflight(B, NOW - 1);
      tx.clients.startInflight(OLD_CLIENT, NOW + 9_000);
    });

    const count = (keyId: string | null) =>
      database.read((tx) => tx.clients.getInflightCount(NOW, keyId));
    expect(await count(LIVE)).toBe(1);
    expect(await count(OLD)).toBe(1);
    expect(await count(null)).toBe(0);
  });

  it("FR-5: deleteExpired removes expired hits and clients with nothing left that lasts", async () => {
    await write((tx) => {
      tx.clients.addHit(A, NOW - RATE_LIMIT_WINDOW_MS);
      tx.clients.addHit(A, NOW - 1_000);
      tx.clients.addHit(B, NOW - RATE_LIMIT_WINDOW_MS - 1);
      tx.clients.completeWithCooldown(OLD_CLIENT, NOW + 1);
    });

    await write((tx) => tx.clients.deleteExpired(NOW));

    expect(storedClients(folder.file)).toEqual([
      { id: A, cooldownUntil: null, inflightUntil: null, hits: [NOW - 1_000] },
      { id: OLD_CLIENT, cooldownUntil: NOW + 1, inflightUntil: null, hits: [] },
    ]);
    await write((tx) => tx.clients.deleteExpired(NOW + RATE_LIMIT_WINDOW_MS));
    expect(storedClients(folder.file)).toEqual([]);
  });

  it("FR-5: deleteOtherKeys keeps the live key's clients; without a key every client goes", async () => {
    await write((tx) => {
      tx.clients.addHit(A, NOW);
      tx.clients.addHit(OLD_CLIENT, NOW);
    });

    await write((tx) => tx.clients.deleteOtherKeys(LIVE));
    expect(storedClients(folder.file).map((client) => client.id)).toEqual([A]);

    await write((tx) => tx.clients.deleteOtherKeys(null));
    expect(storedClients(folder.file)).toEqual([]);
  });

  it.each([
    "203.0.113.7",
    "2001:0db8:0000:0000::/64",
    "x'); DROP TABLE client; --",
    "",
  ])(
    "NFR-7: rejects the id %j, which is not a pseudonym, and stores nothing",
    async (id) => {
      await expect(write((tx) => tx.clients.addHit(id, NOW))).rejects.toThrow(
        StateUnavailableError,
      );
      await expect(
        write((tx) => tx.clients.startInflight(id, NOW)),
      ).rejects.toThrow(StateUnavailableError);

      await write((tx) => tx.clients.addHit(A, NOW));
      expect(storedClients(folder.file).map((client) => client.id)).toEqual([
        A,
      ]);
    },
  );

  it("NFR-7: a pseudonym with every allowed character is stored literally", async () => {
    const unusual = formatPseudonym("a-_Z09zz", "-_-_AZaz09-_-_-_");

    await write((tx) => tx.clients.addHit(unusual, NOW));

    expect(storedClients(folder.file).map((client) => client.id)).toEqual([
      unusual,
    ]);
  });
});

describe("StatsRepository", () => {
  const DAY = "2026-11-09";

  it("AC-8: counts AI calls, tokens and results per day and reads each day back on its own", async () => {
    await write((tx) => {
      tx.stats.incrementAiCalls(DAY);
      tx.stats.incrementAiCalls(DAY);
      tx.stats.addTokens(DAY, 150);
      tx.stats.addTokens(DAY, 120);
      tx.stats.incrementResult(DAY, "success");
      tx.stats.incrementResult(DAY, "success");
      tx.stats.incrementResult(DAY, "error");
      tx.stats.incrementResult("2026-11-10", "wait");
      tx.stats.addTokens("2026-11-10", 7);
    });

    expect(storedDays(folder.file)).toEqual([
      {
        day: DAY,
        count: 2,
        tokens: 270,
        results: { success: 2, error: 1 },
      },
      {
        day: "2026-11-10",
        count: 0,
        tokens: 7,
        results: { wait: 1 },
      },
    ]);
  });

  it("AC-8: a new day starts at zero and leaves the earlier day unchanged", async () => {
    await write((tx) => tx.stats.incrementAiCalls(DAY));

    const tomorrow = NOW + DAY_MS;
    expect(
      await database.read((tx) => tx.stats.getCurrentDayData(tomorrow)),
    ).toEqual({
      day: "2026-11-10",
      count: 0,
      tokens: 0,
      results: noResults(),
    });
    expect(storedDays(folder.file)).toEqual([
      { day: DAY, count: 1, tokens: 0, results: {} },
    ]);
  });

  it("D-7: an earlier time counts into the newest stored day, never into a finished one", async () => {
    await write((tx) => tx.stats.incrementAiCalls("2026-11-10"));

    const day = await write((tx) => tx.stats.currentDay(NOW));

    expect(day).toBe("2026-11-10");
  });

  it("rejects a token count that is not a non-negative integer", async () => {
    await expect(write((tx) => tx.stats.addTokens(DAY, -1))).rejects.toThrow(
      StateUnavailableError,
    );
    await expect(write((tx) => tx.stats.addTokens(DAY, 1.5))).rejects.toThrow(
      StateUnavailableError,
    );
  });

  it("keeps the AI block until it ends", async () => {
    await write((tx) => tx.stats.blockAiUntil(NOW + 120_000));

    const blocked = (now: number) =>
      write((tx) => tx.stats.getAiBlockedUntil(now));
    expect(await blocked(NOW)).toBe(NOW + 120_000);
    expect(await blocked(NOW + 120_000)).toBeNull();
  });

  it("AC-9: on day 30 days 1 to 30 remain and day 0 is gone", async () => {
    const day0 = Date.UTC(2026, 10, 1, 12);
    for (let day = 0; day <= 30; day++) {
      const now = day0 + day * DAY_MS;
      await write((tx) => {
        prune(tx, now);
        tx.stats.incrementResult(tx.stats.currentDay(now), "success");
      });
    }

    const days = storedDays(folder.file);

    expect(days.map(({ day }) => day)).toEqual(
      Array.from({ length: 30 }, (_, index) =>
        new Date(day0 + (index + 1) * DAY_MS).toISOString().slice(0, 10),
      ),
    );
    expect(days.every((day) => day.results.success === 1)).toBe(true);
  });

  it("AC-9: after a long gap only days within the range remain", async () => {
    await write((tx) => {
      tx.stats.incrementAiCalls("2026-09-01");
      tx.stats.incrementAiCalls("2026-10-10");
      tx.stats.incrementAiCalls("2026-10-11");
    });

    await write((tx) => prune(tx, NOW));

    expect(storedDays(folder.file)).toEqual([
      { day: "2026-10-11", count: 1, tokens: 0, results: {} },
    ]);
  });

  it("deleteExpired drops an ended AI block", async () => {
    await write((tx) => tx.stats.blockAiUntil(NOW));

    await write((tx) => tx.stats.deleteExpired(NOW));

    await write((tx) => tx.stats.blockAiUntil(NOW + 5));
    expect(await write((tx) => tx.stats.getAiBlockedUntil(NOW))).toBe(NOW + 5);
  });

  it("AC-9: the history holds no client identifier", async () => {
    await write((tx) => {
      tx.clients.addHit(A, NOW);
      tx.stats.incrementResult(DAY, "success");
      tx.stats.addTokens(DAY, 3);
    });

    const history = JSON.stringify(
      storedRows(folder.file, ["daily_stats", "daily_result", "app_state"]),
    );
    expect(history).toContain(DAY);
    expect(history).not.toContain(LIVE);
    expect(history).not.toContain("aaaaaaaaaaaaaaaa");
  });
});

describe("read-only views", () => {
  it("FR-2: a reader offers no writing method", async () => {
    const methods = await database.read((tx) => ({
      clients: Object.keys(tx.clients),
      stats: Object.keys(tx.stats),
    }));

    expect(methods).toEqual({
      clients: ["getInflightCount"],
      stats: ["getCurrentDayData"],
    });
  });
});
