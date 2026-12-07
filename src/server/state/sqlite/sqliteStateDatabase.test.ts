// @vitest-environment node
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { noResults } from "@/shared/metricsContract";
import {
  createStateFolder,
  createTestDatabase,
  execOnFile,
  storedRows,
} from "@/test/stateTestDatabase";
import { formatPseudonym } from "../../privacy/pseudonym";
import { StateUnavailableError } from "../types";
import { MIGRATIONS } from "./migrations";
import { DATABASE_FILE } from "./sqliteStateDatabase";

const NOW = Date.UTC(2026, 10, 9, 12);
const DAY = "2026-11-09";
const CLIENT = formatPseudonym("liveKey0", "aaaaaaaaaaaaaaaa");
/** A log line: fixed text, optionally SQLite's numeric code; never a value or a path. */
const LOG_LINE = /^[a-z -]+( \(code \d+\))?$/i;

let folder: ReturnType<typeof createStateFolder>;

beforeEach(() => {
  folder = createStateFolder();
});
afterEach(() => folder.remove());

const userVersion = (file: string) => {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return db.prepare("PRAGMA user_version").get()?.user_version;
  } finally {
    db.close();
  }
};

/** Counts timer ticks while `promise` runs, to show the event loop stays free. */
async function ticksDuring<T>(promise: Promise<T>) {
  let ticks = 0;
  const interval = setInterval(() => ticks++, 10);
  const settled = await promise.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  );
  clearInterval(interval);
  return { settled, ticks };
}

describe("creation and transactions", () => {
  it("AC-1: a missing state folder and database are created; no state.json, no journal left", async () => {
    const directory = join(folder.directory, "nested", "state");
    const { database } = createTestDatabase(directory);

    await database.transact((tx) => tx.clients.addHit(CLIENT, NOW));

    expect(readdirSync(directory)).toEqual([DATABASE_FILE]);
    expect(userVersion(join(directory, DATABASE_FILE))).toBe(MIGRATIONS.length);
  });

  it("AC-5: a write failing in the middle of a change leaves nothing of it", async () => {
    const { database } = createTestDatabase(folder.directory);
    await database.transact((tx) => tx.stats.incrementAiCalls(DAY));

    await expect(
      database.transact((tx) => {
        tx.stats.incrementAiCalls(DAY);
        tx.clients.addHit(CLIENT, NOW);
        throw new Error("failed in the middle");
      }),
    ).rejects.toThrow(StateUnavailableError);

    expect(
      storedRows(folder.file, ["client", "client_hit", "daily_stats"]),
    ).toEqual([{ day: DAY, ai_calls: 1, tokens: 0 }]);
    expect(readdirSync(folder.directory)).toEqual([DATABASE_FILE]);
  });

  it("AC-4: parallel changes neither lose nor double count an update", async () => {
    const { database } = createTestDatabase(folder.directory);

    await Promise.all(
      Array.from({ length: 50 }, (_, index) =>
        database.transact((tx) => {
          tx.stats.incrementAiCalls(DAY);
          tx.stats.addTokens(DAY, 2);
          tx.stats.incrementResult(DAY, index % 2 ? "success" : "error");
        }),
      ),
    );

    expect(
      await database.read((tx) => tx.stats.getCurrentDayData(NOW)),
    ).toEqual({
      day: DAY,
      count: 50,
      tokens: 100,
      results: { ...noResults(), success: 25, error: 25 },
    });
  });

  it("AC-3: stored data survives a new instance (restart)", async () => {
    await createTestDatabase(folder.directory).database.transact((tx) => {
      tx.stats.incrementAiCalls(DAY);
      tx.stats.addTokens(DAY, 40);
      tx.stats.blockAiUntil(NOW + 60_000);
    });

    const restarted = createTestDatabase(folder.directory).database;

    expect(
      await restarted.transact((tx) => [
        tx.stats.getCurrentDayData(NOW).count,
        tx.stats.getCurrentDayData(NOW).tokens,
        tx.stats.getAiBlockedUntil(NOW),
      ]),
    ).toEqual([1, 40, NOW + 60_000]);
  });

  it("FR-2, AC-2: reading leaves the file bytes unchanged", async () => {
    const { database } = createTestDatabase(folder.directory);
    await database.transact((tx) => {
      tx.stats.incrementAiCalls(DAY);
      tx.clients.startInflight(CLIENT, NOW + 9_000);
    });
    const before = readFileSync(folder.file);
    const modified = statSync(folder.file).mtimeMs;

    for (let index = 0; index < 3; index++) {
      await database.read((tx) => [
        tx.stats.getCurrentDayData(NOW + index * 86_400_000),
        tx.clients.getInflightCount(NOW, "liveKey0"),
      ]);
    }

    expect(readFileSync(folder.file).equals(before)).toBe(true);
    expect(statSync(folder.file).mtimeMs).toBe(modified);
    expect(readdirSync(folder.directory)).toEqual([DATABASE_FILE]);
  });
});

describe("failure handling (AC-15)", () => {
  it("a garbage file fails in time, stays unchanged and is logged without content", async () => {
    const garbage = Buffer.from(
      "not a database, just text about 203.0.113.7 ".repeat(200),
    );
    writeFileSync(folder.file, garbage);
    const { database, logLines } = createTestDatabase(folder.directory);

    const started = performance.now();
    await expect(
      database.transact((tx) => tx.stats.incrementAiCalls(DAY)),
    ).rejects.toThrow(StateUnavailableError);
    await expect(
      database.read((tx) => tx.stats.getCurrentDayData(NOW)),
    ).rejects.toThrow(StateUnavailableError);

    expect(performance.now() - started).toBeLessThan(1_000);
    expect(readFileSync(folder.file).equals(garbage)).toBe(true);
    expect(logLines).toHaveLength(2);
    for (const line of logLines) expect(line).toMatch(LOG_LINE);
    expect(JSON.stringify(logLines)).not.toContain("203.0.113.7");
  });

  it("an unwritable location fails safe", async () => {
    const blocker = join(folder.directory, "not-a-folder");
    writeFileSync(blocker, "x");
    const { database, logLines } = createTestDatabase(join(blocker, "state"));

    await expect(
      database.transact((tx) => tx.stats.incrementAiCalls(DAY)),
    ).rejects.toThrow(StateUnavailableError);
    expect(logLines).toEqual(["operation failed"]);
  });

  it("a structure without the expected tables is unusable and not repaired", async () => {
    execOnFile(folder.file, `PRAGMA user_version = ${MIGRATIONS.length}`);
    const { database, logLines } = createTestDatabase(folder.directory);

    await expect(
      database.transact((tx) => tx.clients.addHit(CLIENT, NOW)),
    ).rejects.toThrow(StateUnavailableError);

    expect(storedRows(folder.file, ["sqlite_schema"])).toEqual([]);
    expect(logLines).toEqual(["database error (code 1)"]);
  });

  it("an invalid stored row is an error, not a figure", async () => {
    const { database, logLines } = createTestDatabase(folder.directory);
    await database.transact((tx) => tx.stats.incrementAiCalls(DAY));
    execOnFile(
      folder.file,
      `UPDATE daily_stats SET tokens = -5 WHERE day = '${DAY}'`,
    );

    await expect(
      database.read((tx) => tx.stats.getCurrentDayData(NOW)),
    ).rejects.toThrow(StateUnavailableError);
    expect(logLines).toEqual(["Invalid stored row"]);
  });

  it("a lock held too long fails after the lock wait without blocking the event loop, and works again once released", async () => {
    const { database, logLines } = createTestDatabase(folder.directory);
    await database.transact((tx) => tx.stats.incrementAiCalls(DAY));
    const before = readFileSync(folder.file);
    const holder = new DatabaseSync(folder.file);
    holder.exec("BEGIN IMMEDIATE");

    const { settled, ticks } = await ticksDuring(
      database.transact((tx) => tx.stats.incrementAiCalls(DAY)),
    );

    expect(settled.ok).toBe(false);
    expect(settled.ok ? null : settled.error).toBeInstanceOf(
      StateUnavailableError,
    );
    expect(ticks).toBeGreaterThan(5);
    expect(logLines).toEqual(["busy past the lock wait (code 5)"]);
    expect(readFileSync(folder.file).equals(before)).toBe(true);

    holder.exec("ROLLBACK");
    holder.close();
    await database.transact((tx) => tx.stats.incrementAiCalls(DAY));
    expect(
      (await database.read((tx) => tx.stats.getCurrentDayData(NOW))).count,
    ).toBe(2);
  });
});

describe("migrations (AC-13, FR-10, FR-11)", () => {
  const SECOND_STEP =
    "ALTER TABLE daily_stats ADD COLUMN peak INTEGER; CREATE TABLE later (id INTEGER PRIMARY KEY) STRICT;";

  async function versionOneWithData() {
    const { database } = createTestDatabase(folder.directory);
    await database.transact((tx) => {
      tx.stats.incrementAiCalls(DAY);
      tx.clients.addHit(CLIENT, NOW);
    });
  }

  it("upgrades an older structure without losing data; a second start changes nothing", async () => {
    await versionOneWithData();
    const upgraded = createTestDatabase(folder.directory, {
      migrations: [...MIGRATIONS, SECOND_STEP],
    }).database;

    await upgraded.transact((tx) => tx.stats.incrementAiCalls(DAY));

    expect(userVersion(folder.file)).toBe(2);
    expect(storedRows(folder.file, ["daily_stats", "later"])).toEqual([
      { day: DAY, ai_calls: 2, tokens: 0, peak: null },
    ]);
    const before = readFileSync(folder.file);
    await upgraded.read((tx) => tx.stats.getCurrentDayData(NOW));
    expect(readFileSync(folder.file).equals(before)).toBe(true);
  });

  it("a failed upgrade leaves the database as before, usable by the release that wrote it, and succeeds on retry", async () => {
    await versionOneWithData();
    const broken = createTestDatabase(folder.directory, {
      migrations: [
        ...MIGRATIONS,
        "CREATE TABLE later (id INTEGER PRIMARY KEY) STRICT; CREATE TABLE client (x INTEGER);",
      ],
    }).database;

    await expect(
      broken.transact((tx) => tx.stats.incrementAiCalls(DAY)),
    ).rejects.toThrow(StateUnavailableError);

    expect(userVersion(folder.file)).toBe(1);
    expect(
      storedRows(folder.file, ["sqlite_schema"]).some((row) =>
        JSON.stringify(row).includes('"later"'),
      ),
    ).toBe(false);
    const current = createTestDatabase(folder.directory).database;
    expect(
      (await current.read((tx) => tx.stats.getCurrentDayData(NOW))).count,
    ).toBe(1);

    const fixed = createTestDatabase(folder.directory, {
      migrations: [...MIGRATIONS, SECOND_STEP],
    }).database;
    await fixed.transact((tx) => tx.stats.incrementAiCalls(DAY));
    expect(userVersion(folder.file)).toBe(2);
  });

  it("FR-11: a newer database with an extra column, table, result name and key is used as it is and keeps them", async () => {
    const later = createTestDatabase(folder.directory, {
      migrations: [
        ...MIGRATIONS,
        `${SECOND_STEP} ALTER TABLE client ADD COLUMN note TEXT;`,
      ],
    }).database;
    await later.transact((tx) => tx.stats.incrementAiCalls(DAY));
    execOnFile(
      folder.file,
      `INSERT INTO daily_result (day, result, count) VALUES ('${DAY}', 'future_result', 4);
       INSERT INTO app_state (key, value) VALUES ('future_key', 9);
       INSERT INTO later (id) VALUES (1);`,
    );

    const current = createTestDatabase(folder.directory).database;
    await current.transact((tx) => {
      tx.stats.incrementResult(DAY, "success");
      tx.clients.completeWithCooldown(CLIENT, NOW + 10_000);
      tx.stats.blockAiUntil(NOW + 1);
    });
    const today = await current.read((tx) => tx.stats.getCurrentDayData(NOW));

    expect(today).toEqual({
      day: DAY,
      count: 1,
      tokens: 0,
      results: { ...noResults(), success: 1 },
    });
    expect(userVersion(folder.file)).toBe(2);
    expect(storedRows(folder.file, ["later", "app_state"])).toEqual(
      expect.arrayContaining([{ id: 1 }, { key: "future_key", value: 9 }]),
    );
    expect(storedRows(folder.file, ["daily_result"])).toContainEqual({
      day: DAY,
      result: "future_result",
      count: 4,
    });
  });
});

describe("compact", () => {
  it("keeps the live data and the version and shrinks the file", async () => {
    const { database } = createTestDatabase(folder.directory);
    await database.transact((tx) => {
      for (let index = 0; index < 3_000; index++) {
        tx.clients.addHit(
          formatPseudonym("liveKey0", String(index).padStart(16, "x")),
          NOW,
        );
      }
      tx.stats.incrementAiCalls(DAY);
    });
    await database.transact((tx) => tx.clients.deleteExpired(NOW + 120_000));
    const before = statSync(folder.file).size;

    await database.compact();

    expect(statSync(folder.file).size).toBeLessThan(before);
    expect(userVersion(folder.file)).toBe(MIGRATIONS.length);
    expect(
      (await database.read((tx) => tx.stats.getCurrentDayData(NOW))).count,
    ).toBe(1);
    expect(readdirSync(folder.directory)).toEqual([DATABASE_FILE]);
  });

  it("AC-24: fails busy without blocking the event loop while another connection holds a lock", async () => {
    const { database, logLines } = createTestDatabase(folder.directory);
    await database.transact((tx) => tx.stats.incrementAiCalls(DAY));
    const holder = new DatabaseSync(folder.file);
    holder.exec("BEGIN IMMEDIATE");

    const { settled, ticks } = await ticksDuring(database.compact());
    holder.exec("ROLLBACK");
    holder.close();

    expect(settled.ok).toBe(false);
    expect(ticks).toBeGreaterThan(5);
    expect(logLines).toEqual(["busy past the lock wait (code 5)"]);
  });
});

describe("the database file is not created elsewhere", () => {
  it("FR-1: nothing outside the state folder", async () => {
    const sibling = join(folder.directory, "sibling");
    mkdirSync(sibling);
    const { database } = createTestDatabase(join(folder.directory, "state"));

    await database.transact((tx) => tx.stats.incrementAiCalls(DAY));

    expect(readdirSync(sibling)).toEqual([]);
    expect(readdirSync(folder.directory).sort()).toEqual(["sibling", "state"]);
  });
});
