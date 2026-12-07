// @vitest-environment node
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createStateFolder,
  createTestDatabase,
  storedRows,
} from "@/test/stateTestDatabase";
import { formatPseudonym } from "../../privacy/pseudonym";
import { dayOf, HISTORY_DAYS } from "../days";
import { prune } from "../prune";
import type { SqliteStateDatabase } from "./sqliteStateDatabase";

const MB = 1_000_000;
const NOW = Date.UTC(2026, 10, 9, 12);
/** Design 017: the lock wait the cleanup must stay well below. */
const LOCK_WAIT_MS = 3_000;

let folder: ReturnType<typeof createStateFolder>;
let database: SqliteStateDatabase;

beforeEach(() => {
  folder = createStateFolder();
  database = createTestDatabase(folder.directory).database;
});
afterEach(() => folder.remove());

const pseudonym = (keyId: string, index: number) =>
  formatPseudonym(keyId, String(index).padStart(16, "x"));

const sizes = () =>
  readdirSync(folder.directory).map(
    (name) => statSync(join(folder.directory, name)).size,
  );

/** The design's worst case: 20,000 hits within 60 s, each from another client with a cooldown. */
async function fillToTheBound() {
  for (let batch = 0; batch < 20; batch++) {
    await database.transact((tx) => {
      for (let index = 0; index < 1_000; index++) {
        const client = pseudonym("liveKey0", batch * 1_000 + index);
        tx.clients.addHit(client, NOW + batch * 1_000 + index);
        tx.clients.completeWithCooldown(client, NOW + 70_000);
      }
    });
  }
}

describe("size bound (NFR-5)", () => {
  it("AC-21: 20,000 hits within 60 s keep the main file under 10 MB and all files under 20 MB", async () => {
    await fillToTheBound();

    const [main = 0] = sizes();
    expect(main).toBeLessThan(10 * MB);
    expect(sizes().reduce((sum, size) => sum + size, 0)).toBeLessThan(20 * MB);
  });

  it("AC-24: compact at the size bound takes well under the lock wait", async () => {
    await fillToTheBound();

    const started = performance.now();
    await database.compact();

    expect(performance.now() - started).toBeLessThan(LOCK_WAIT_MS / 3);
  });

  it("AC-21: months of traffic with a cleanup every midnight stay small and keep 30 days", async () => {
    const DAY_MS = 86_400_000;
    const start = Date.UTC(2026, 0, 1);
    let largest = 0;
    for (let day = 0; day < 120; day++) {
      const keyId = `day${String(day).padStart(5, "0")}`;
      const midday = start + day * DAY_MS + DAY_MS / 2;
      await database.transact((tx) => {
        prune(tx, midday);
        const today = tx.stats.currentDay(midday);
        for (let index = 0; index < 500; index++) {
          const client = pseudonym(keyId, index);
          for (let hit = 0; hit < 3; hit++) {
            tx.clients.addHit(client, midday + index * 10 + hit);
          }
          tx.clients.completeWithCooldown(client, midday + 10_000);
          tx.stats.incrementAiCalls(today);
          tx.stats.addTokens(today, 300);
          tx.stats.incrementResult(today, index % 7 ? "success" : "not_found");
        }
      });
      largest = Math.max(largest, ...sizes());

      const midnight = start + (day + 1) * DAY_MS;
      await database.transact((tx) => {
        tx.clients.deleteOtherKeys(null);
        prune(tx, midnight);
      });
      await database.compact();
    }

    expect(largest).toBeLessThan(MB);
    expect(Math.max(...sizes())).toBeLessThan(100_000);
    const days = storedRows(folder.file, ["daily_stats"]);
    // The day that began at the last midnight is in the range but has no figures yet.
    expect(days).toHaveLength(HISTORY_DAYS - 1);
    expect(storedRows(folder.file, ["client", "client_hit"])).toEqual([]);
    expect(days).toContainEqual(
      expect.objectContaining({ day: dayOf(start + 119 * DAY_MS) }),
    );
  }, 120_000);
});
