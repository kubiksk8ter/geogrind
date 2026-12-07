// @vitest-environment node
import { watch } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDatabase } from "@/test/stateTestDatabase";
import { findTraces, type TraceNeedles } from "@/test/traceSearch";
import { compact, openConnection } from "./connection";
import { MIGRATIONS } from "./migrations";

/**
 * Spec 017 FR-8: deleted client data is unreachable at once, and after `compact` no pseudonym
 * or time of a deleted client is left in any file. SQLite leaves fragments of deleted index
 * cells in pages it rebuilds; `compact` (`VACUUM`) erases them.
 */

const DB_FILE = "geogrind.db";
/** Seeds 5, 6 and 17 are known to leave fragments before `compact` with SQLite 3.54. */
const SEEDS = [1, 5, 6, 17];

// Thousands of synchronous commits and byte searches of whole files.
vi.setConfig({ testTimeout: 120_000 });

let root: string;
let folderCount = 0;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "geogrind-trace-"));
});
afterAll(() => rm(root, { recursive: true, force: true }));

async function newFolder(): Promise<string> {
  const folder = join(root, `case-${folderCount++}`);
  await mkdir(folder);
  return folder;
}

/** Deterministic pseudo-random numbers in [0, 1). */
function seededRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const BASE64URL = [
  ..."ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_",
];
const KEY_ID = "liveKey0";

interface SimClient {
  id: string;
  digest: string;
  /** Every time ever written for this client (hits, cooldown, in-flight). */
  times: number[];
  liveHits: number[];
}

interface Simulation {
  live: Map<string, SimClient>;
  deleted: SimClient[];
  /** Hits deleted on expiry while their client stayed. */
  deletedHitTimes: Set<number>;
}

function pick<T>(random: () => number, items: readonly T[]): T {
  const item = items[Math.floor(random() * items.length)];
  if (item === undefined) throw new Error("empty");
  return item;
}

/**
 * Random inserts, updates, deletes, expiries and cascade deletes in transactions of random
 * size, one connection each, until the hit index has several levels; it ends with one more
 * state change that deletes clients (cascading to their hits) and expires hits.
 */
function simulate(file: string, seed: number): Simulation {
  const random = seededRandom(seed);
  let now = Date.UTC(2026, 11, 2, 12);
  const tick = () => {
    now += 1 + Math.floor(random() * 3);
    return now;
  };
  const sim: Simulation = {
    live: new Map(),
    deleted: [],
    deletedHitTimes: new Set(),
  };
  const usedDigests = new Set<string>();

  function newClient(): SimClient {
    let digest = "";
    while (digest === "" || usedDigests.has(digest)) {
      digest = Array.from({ length: 16 }, () => pick(random, BASE64URL)).join(
        "",
      );
    }
    usedDigests.add(digest);
    return { id: `${KEY_ID}~${digest}`, digest, times: [], liveHits: [] };
  }

  const liveHitTimes = () =>
    [...sim.live.values()]
      .flatMap((client) => client.liveHits)
      .sort((a, b) => a - b);
  /** The time of the `count`-th oldest live hit, so expiring up to it removes `count` hits. */
  const oldestLiveHit = (count: number) =>
    liveHitTimes()[count - 1] ?? Number.NEGATIVE_INFINITY;

  const operations = (db: DatabaseSync) => ({
    addClient() {
      const client = newClient();
      db.prepare("INSERT INTO client (id, key_id) VALUES (?, ?)").run(
        client.id,
        KEY_ID,
      );
      sim.live.set(client.id, client);
      const hits = 1 + Math.floor(random() * 8);
      for (let index = 0; index < hits; index++) this.addHit(client);
    },
    addHit(client: SimClient) {
      const at = tick();
      db.prepare("INSERT INTO client_hit (at, client_id) VALUES (?, ?)").run(
        at,
        client.id,
      );
      client.times.push(at);
      client.liveHits.push(at);
    },
    markInflightThenCooldown(client: SimClient) {
      const inflight = tick();
      db.prepare("UPDATE client SET inflight_until = ? WHERE id = ?").run(
        inflight,
        client.id,
      );
      const cooldown = tick();
      db.prepare(
        "UPDATE client SET inflight_until = NULL, cooldown_until = ? WHERE id = ?",
      ).run(cooldown, client.id);
      client.times.push(inflight, cooldown);
    },
    deleteClient(client: SimClient) {
      db.prepare("DELETE FROM client WHERE id = ?").run(client.id);
      sim.live.delete(client.id);
      sim.deleted.push(client);
    },
    expireHits(upTo: number) {
      db.prepare("DELETE FROM client_hit WHERE at <= ?").run(upTo);
      for (const client of sim.live.values()) {
        for (const at of client.liveHits) {
          if (at <= upTo) sim.deletedHitTimes.add(at);
        }
        client.liveHits = client.liveHits.filter((at) => at > upTo);
      }
    },
  });

  function transaction(change: (ops: ReturnType<typeof operations>) => void) {
    const db = openConnection(file, MIGRATIONS);
    try {
      db.exec("BEGIN IMMEDIATE");
      change(operations(db));
      db.exec("COMMIT");
    } finally {
      db.close();
    }
  }

  function randomOperation(ops: ReturnType<typeof operations>) {
    const roll = random();
    const clients = [...sim.live.values()];
    if (roll < 0.3 || clients.length < 20) ops.addClient();
    else if (roll < 0.75) ops.addHit(pick(random, clients));
    else if (roll < 0.85) ops.markInflightThenCooldown(pick(random, clients));
    else if (roll < 0.998) ops.deleteClient(pick(random, clients));
    else ops.expireHits(oldestLiveHit(200));
  }

  for (
    let round = 0;
    round < 1_000 && liveHitTimes().length < 12_000;
    round++
  ) {
    const count = 1 + Math.floor(random() * 200);
    transaction((ops) => {
      for (let index = 0; index < count; index++) randomOperation(ops);
    });
  }
  transaction((ops) => {
    for (const client of [...sim.live.values()].slice(0, 40)) {
      ops.deleteClient(client);
    }
    ops.expireHits(oldestLiveHit(500));
  });
  return sim;
}

function deletedNeedles(sim: Simulation): TraceNeedles {
  return {
    texts: sim.deleted.flatMap((client) => [client.id, client.digest]),
    integers: [
      ...sim.deleted.flatMap((client) => client.times),
      ...sim.deletedHitTimes,
    ],
  };
}

/** Live data of 50 clients, which every search must find (control). */
function liveSample(sim: Simulation) {
  const clients = [...sim.live.values()].slice(0, 50);
  return {
    ids: clients.map((client) => client.id),
    hits: clients.flatMap((client) => client.liveHits),
  };
}

/** Every value of every row in every table, read through ordinary queries. */
function allStoredValues(db: DatabaseSync): Set<unknown> {
  const tables = db
    .prepare("SELECT name FROM sqlite_schema WHERE type = 'table'")
    .all()
    .map((row) => String(row.name));
  const values = new Set<unknown>();
  for (const table of tables) {
    for (const row of db.prepare(`SELECT * FROM "${table}"`).all()) {
      for (const value of Object.values(row)) values.add(value);
    }
  }
  return values;
}

function treeLevels(db: DatabaseSync, name: string): number {
  const row = db
    .prepare(
      "SELECT max(length(path) - length(replace(path, '/', ''))) AS levels FROM dbstat WHERE name = ?",
    )
    .get(name);
  return Number(row?.levels ?? 0);
}

function liveContent(db: DatabaseSync) {
  return {
    version: db.prepare("PRAGMA user_version").get()?.user_version,
    clients: db
      .prepare("SELECT id FROM client ORDER BY id")
      .all()
      .map((row) => row.id),
    hits: db.prepare("SELECT count(*) AS n FROM client_hit").get()?.n,
  };
}

function expectedContent(sim: Simulation) {
  return {
    version: MIGRATIONS.length,
    clients: [...sim.live.keys()].sort(),
    hits: [...sim.live.values()].reduce(
      (sum, client) => sum + client.liveHits.length,
      0,
    ),
  };
}

async function expectLiveSampleFound(folder: string, sim: Simulation) {
  const { ids, hits } = liveSample(sim);
  const found = await findTraces(folder, { texts: ids, integers: hits });
  const foundTexts = new Set(found.map((entry) => entry.split(": ")[1]));
  for (const id of ids) expect(foundTexts).toContain(id);
  expect(found.length).toBeGreaterThan(ids.length + hits.length);
}

/** Runs `fn` with the temporary folder of SQLite pointed at `folder`; returns what was created there. */
async function watchTemporaryFiles(
  folder: string,
  fn: () => void,
): Promise<string[]> {
  const names = ["TMP", "TEMP", "TMPDIR", "SQLITE_TMPDIR"] as const;
  const saved = names.map((name) => process.env[name]);
  const events: string[] = [];
  const watcher = watch(folder, (_type, file) => events.push(String(file)));
  try {
    for (const name of names) process.env[name] = folder;
    fn();
    // The watcher reports after the synchronous call, on the event loop.
    await new Promise((resolve) => setTimeout(resolve, 200));
    return events;
  } finally {
    watcher.close();
    names.forEach((name, index) => {
      const value = saved[index];
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    });
  }
}

const fragmentsBeforeCompact = new Map<number, number>();

describe("FR-8: deleted client data is unreachable at once and erased by compact", () => {
  it.each(SEEDS)(
    "AC-10: seed %i – unreachable after the deleting change, no trace in any file after compact with a connection open",
    async (seed) => {
      const folder = await newFolder();
      const file = join(folder, DB_FILE);
      const sim = simulate(file, seed);
      const needles = deletedNeedles(sim);
      // The app keeps a connection open the whole time.
      const app = openConnection(file, MIGRATIONS);
      try {
        expect(treeLevels(app, "client_hit_client")).toBeGreaterThanOrEqual(3);
        expect(treeLevels(app, "client")).toBeGreaterThanOrEqual(2);
        expect(sim.deleted.length).toBeGreaterThan(1_000);
        expect(sim.deletedHitTimes.size).toBeGreaterThan(1_000);

        const stored = allStoredValues(app);
        const reachable = [
          ...(needles.texts ?? []),
          ...(needles.integers ?? []),
        ].filter((value) => stored.has(value));
        expect(reachable).toEqual([]);
        const { database } = createTestDatabase(folder);
        const throughRepositories = await database.transact((tx) =>
          sim.deleted.filter((client) => {
            const hits = tx.clients.getHitsSince(client.id, 0);
            const limits = tx.clients.getLiveLimits(client.id, 0);
            return hits.count > 0 || Object.keys(limits).length > 0;
          }),
        );
        expect(throughRepositories).toEqual([]);

        fragmentsBeforeCompact.set(
          seed,
          (await findTraces(folder, needles)).length,
        );

        const temporaryFiles = await watchTemporaryFiles(
          await newFolder(),
          () => compact(file, MIGRATIONS),
        );

        expect(temporaryFiles).toEqual([]);
        expect(await findTraces(folder, needles)).toEqual([]);
        await expectLiveSampleFound(folder, sim);
        expect(liveContent(app)).toEqual(expectedContent(sim));
      } finally {
        app.close();
      }
    },
    120_000,
  );

  it("sensitivity: before compact the search finds fragments for at least one seed", () => {
    expect([...fragmentsBeforeCompact.keys()]).toEqual(SEEDS);
    expect(Math.max(...fragmentsBeforeCompact.values())).toBeGreaterThan(0);
  });
});
