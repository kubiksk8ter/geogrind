// @vitest-environment node
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeClock } from "@/test/fakeClock";
import { createFakeRandomBytes } from "@/test/fakeRandomBytes";
import { FakeTimers } from "@/test/fakeTimers";
import {
  createScopedTestDatabase,
  createStateFolder,
  storedClients,
} from "@/test/stateTestDatabase";
import { findTraces } from "@/test/traceSearch";
import type { AppEnv } from "../config/env";
import { CommandLimits } from "../state/limits";
import { SqliteStateDatabase } from "../state/sqlite/sqliteStateDatabase";
import { StateUnavailableError } from "../state/types";
import { createClientKeyring } from "./clientKeyring";
import {
  createKeyExpirySweeper,
  type KeyExpirySweeper,
  SWEEP_RETRY_MS,
} from "./keyExpirySweeper";
import { createSweepJob } from "./sweepJob";

const MIDNIGHT = Date.UTC(2026, 10, 10);
const CLIENT_COUNT = 40;
const waitForIo = <T>(check: () => T | Promise<T>) =>
  vi.waitFor(check, { timeout: 10_000 });

let folder: ReturnType<typeof createStateFolder>;

// Real disk I/O with many synchronous commits is slow while every test worker runs.
vi.setConfig({ testTimeout: 30_000 });

beforeEach(() => {
  folder = createStateFolder();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  folder.remove();
});

function envFor(stateDir: string): AppEnv {
  return {
    groqApiKey: "gsk_test_key_not_real",
    groqModel: "test-model",
    geocoderUrl: "https://geo.test",
    geocoderContact: undefined,
    clientIpHeader: undefined,
    appOrigins: ["http://localhost:3000"],
    stateDir,
    dailyCap: 100_000,
  };
}

const ipOf = (index: number) =>
  `198.51.${Math.floor(index / 250)}.${index % 250}`;

/** One server process wired like `privacy/shared`, but with fakes for time, randomness and timers. */
function startServer(
  clock: FakeClock,
  seed = 1,
  env: { current: AppEnv } = { current: envFor(folder.directory) },
) {
  const timers = new FakeTimers();
  const random = createFakeRandomBytes(seed);
  const log = vi.fn<(code: string) => void>();
  let sweeper: KeyExpirySweeper | undefined;
  const keyring = createClientKeyring({
    clock,
    randomBytes: random.randomBytes,
    onKeyCreated: (expiresAt) => sweeper?.arm(expiresAt),
  });
  sweeper = createKeyExpirySweeper({
    clock,
    keyring,
    sweep: createSweepJob({ clock, keyring, loadEnv: () => env.current }),
    log,
    timers,
  });
  const { database } = createScopedTestDatabase(
    folder.directory,
    () => keyring.validKeyId(),
    clock,
  );
  const limits = new CommandLimits(database, clock, 100_000);
  return { keyring, sweeper, timers, random, log, limits, database, env };
}

/** Commands of many clients; returns their pseudonyms. */
async function serveClients(
  server: ReturnType<typeof startServer>,
  count = CLIENT_COUNT,
) {
  const ids: string[] = [];
  for (let index = 0; index < count; index++) {
    const id = server.keyring.pseudonymize(ipOf(index));
    ids.push(id);
    await server.limits.recordHit(id);
    await server.limits.admit(id);
    await server.limits.complete(id);
  }
  return ids;
}

describe("boot sweep", () => {
  it("spec 017 AC-3, AC-7, AC-10: after a stop the previous key's records are deleted and erased at start; the figures stay", async () => {
    const clock = new FakeClock();
    const previous = startServer(clock, 1);
    const oldIds = await serveClients(previous);

    const { sweeper, random, database } = startServer(clock, 2);
    await sweeper.sweepNow();

    expect(storedClients(folder.file)).toEqual([]);
    expect(await findTraces(folder.directory, { texts: oldIds })).toEqual([]);
    expect(
      (await database.read(({ stats }) => stats.getCurrentDayData(clock.now())))
        .count,
    ).toBe(CLIENT_COUNT);
    expect(random.calls).toHaveLength(0);
  });
});

describe("expiry sweep on an idle server", () => {
  it("spec 011 AC-5, AC-11; spec 017 AC-7, AC-10: at midnight the timer destroys the key, deletes the records and erases them from the files", async () => {
    const clock = new FakeClock();
    const server = startServer(clock);
    const ids = await serveClients(server);
    expect(server.timers.delays()).toEqual([MIDNIGHT - clock.now()]);

    clock.set(MIDNIGHT);
    server.timers.fireAll();

    await waitForIo(async () => {
      expect(storedClients(folder.file)).toEqual([]);
      expect(await findTraces(folder.directory, { texts: ids })).toEqual([]);
    });
    expect(server.random.calls[0]?.every((byte) => byte === 0)).toBe(true);
    expect(server.keyring.validKeyId()).toBeNull();
    // The sweep never creates a key: only the first key and its keyId were drawn.
    expect(server.random.calls).toHaveLength(2);
    expect(server.timers.delays()).toEqual([]);
  });
});

describe("failed cleanup (spec 017 AC-7, AC-10)", () => {
  it("a failing storage is logged without content and the retry succeeds once it is available", async () => {
    const clock = new FakeClock();
    const server = startServer(clock);
    const ids = await serveClients(server, 50);
    const blocker = join(folder.directory, "not-a-folder");
    writeFileSync(blocker, "x");
    server.env.current = envFor(join(blocker, "state"));

    clock.set(MIDNIGHT);
    server.timers.fireAll();

    await waitForIo(() =>
      expect(server.log).toHaveBeenCalledWith("StateUnavailableError"),
    );
    expect(server.timers.delays()).toEqual([SWEEP_RETRY_MS]);
    expect(storedClients(folder.file)).toHaveLength(50);

    server.env.current = envFor(folder.directory);
    server.timers.fireAll();

    await waitForIo(async () => {
      expect(storedClients(folder.file)).toEqual([]);
      expect(await findTraces(folder.directory, { texts: ids })).toEqual([]);
    });
    expect(server.timers.delays()).toEqual([]);
  });

  it("a failed compaction fails the cleanup; the retry repeats it and erases the records", async () => {
    const clock = new FakeClock();
    const server = startServer(clock);
    const ids = await serveClients(server);
    // A lock that blocks VACUUM would block the cleanup's own commit as well, so the
    // compaction step fails here as it does when busy past the lock wait.
    const compact = vi
      .spyOn(SqliteStateDatabase.prototype, "compact")
      .mockRejectedValueOnce(new StateUnavailableError("Busy"));

    clock.set(MIDNIGHT);
    server.timers.fireAll();

    await waitForIo(() =>
      expect(server.log).toHaveBeenCalledExactlyOnceWith(
        "StateUnavailableError",
      ),
    );
    expect(storedClients(folder.file)).toEqual([]);
    expect(server.timers.delays()).toEqual([SWEEP_RETRY_MS]);

    server.timers.fireAll();

    await waitForIo(async () => {
      expect(compact).toHaveBeenCalledTimes(2);
      expect(await findTraces(folder.directory, { texts: ids })).toEqual([]);
    });
    expect(server.timers.delays()).toEqual([]);
  });
});

describe("requests during the cleanup (spec 017 AC-24)", () => {
  it("no request waits longer than the lock wait because of the compaction", async () => {
    const clock = new FakeClock();
    const server = startServer(clock);
    await server.database.transact(({ clients }) => {
      for (let index = 0; index < 20_000; index++) {
        const id = server.keyring.pseudonymize(ipOf(index));
        clients.addHit(id, clock.now());
        clients.completeWithCooldown(id, clock.now() + 10_000);
      }
    });
    clock.set(MIDNIGHT);
    const requester = server.keyring.pseudonymize("192.0.2.1");

    const waits: number[] = [];
    const timed = async (operation: () => Promise<unknown>) => {
      const started = performance.now();
      await operation();
      waits.push(performance.now() - started);
    };
    await Promise.all([
      server.sweeper.sweepNow(),
      ...Array.from({ length: 20 }, () =>
        timed(() => server.limits.recordHit(requester)),
      ),
    ]);

    expect(server.log).not.toHaveBeenCalled();
    expect(storedClients(folder.file)).toHaveLength(1);
    expect(Math.max(...waits)).toBeLessThan(3_000);
  }, 30_000);
});
