// @vitest-environment node
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { noResults } from "@/shared/metricsContract";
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
import { DATABASE_FILE } from "../state/sqlite/sqliteStateDatabase";
import { createClientKeyring } from "./clientKeyring";
import { createKeyExpirySweeper } from "./keyExpirySweeper";
import { removeLegacyStateFiles } from "./legacyStateFiles";
import { cleanUpAtStart } from "./startupCleanup";
import { createSweepJob } from "./sweepJob";

const IPV4 = "203.0.113.7";
const IPV6_PREFIX = "2001:0db8:0000:0000::/64";
const OLD_PSEUDONYM = "Abcdefgh~abcdefghijklmnop";

// The start runs the real sweep (transaction and VACUUM) on a real disk.
vi.setConfig({ testTimeout: 30_000 });

let folder: ReturnType<typeof createStateFolder>;

beforeEach(() => {
  folder = createStateFolder();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  folder.remove();
});

const inFolder = (name: string) => join(folder.directory, name);

function writeOldStore() {
  const now = Date.UTC(2026, 10, 9, 12);
  writeFileSync(
    inFolder("state.json"),
    JSON.stringify({
      version: 1,
      daily: {
        day: "2026-11-09",
        count: 77,
        tokens: 4321,
        results: noResults(),
      },
      clients: {
        [IPV4]: { hits: [now - 1_000], cooldownUntil: now + 5_000 },
        [IPV6_PREFIX]: { hits: [now - 1_000] },
        [OLD_PSEUDONYM]: { hits: [now - 1_000] },
      },
    }),
  );
  writeFileSync(inFolder("state.lock"), "4242");
  writeFileSync(inFolder("state.json.4242.tmp"), `{"broken": "${IPV4}`);
  writeFileSync(inFolder("state.json.17.tmp"), "");
  writeFileSync(inFolder("notes.txt"), "keep me");
  writeFileSync(inFolder("state.json.bak"), "not part of the old store");
}

/** A server start with the real sweep job on the test folder. */
function startServer(clock: FakeClock) {
  const log = vi.fn<(code: string) => void>();
  const keyring = createClientKeyring({
    clock,
    randomBytes: createFakeRandomBytes().randomBytes,
  });
  const env: AppEnv = {
    groqApiKey: "gsk_test_key_not_real",
    groqModel: "test-model",
    geocoderUrl: "https://geo.test",
    geocoderContact: undefined,
    clientIpHeader: undefined,
    appOrigins: ["http://localhost:3000"],
    stateDir: folder.directory,
    dailyCap: 100,
  };
  const sweeper = createKeyExpirySweeper({
    clock,
    keyring,
    sweep: createSweepJob({ clock, keyring, loadEnv: () => env }),
    log,
    timers: new FakeTimers(),
  });
  const start = () =>
    cleanUpAtStart({
      stateDirectory: () => folder.directory,
      removeLegacyStateFiles,
      sweepNow: () => sweeper.sweepNow(),
      log,
    });
  return { start, log, keyring };
}

describe("start-up cleanup of the old state store (spec 017 FR-9)", () => {
  it("AC-11: the old file, its lock and temporary copies are gone before any request; other files stay; nothing old is taken over", async () => {
    writeOldStore();
    const clock = new FakeClock();
    const server = startServer(clock);

    await server.start();

    expect(readdirSync(folder.directory).sort()).toEqual(
      [DATABASE_FILE, "notes.txt", "state.json.bak"].sort(),
    );
    expect(storedClients(folder.file)).toEqual([]);
    const { database } = createScopedTestDatabase(
      folder.directory,
      () => server.keyring.validKeyId(),
      clock,
    );
    expect(
      await database.read(({ stats }) => stats.getCurrentDayData(clock.now())),
    ).toEqual({ day: "2026-11-09", count: 0, tokens: 0, results: noResults() });
    expect(
      await findTraces(folder.directory, {
        texts: [IPV4, "2001:0db8", OLD_PSEUDONYM, "4321"],
      }),
    ).toEqual([]);
    expect(server.log).not.toHaveBeenCalled();
  });

  it("AC-11: a damaged state file is deleted without being read", async () => {
    writeFileSync(inFolder("state.json"), "{ not json");
    const server = startServer(new FakeClock());

    await server.start();

    expect(readdirSync(folder.directory)).toEqual([DATABASE_FILE]);
  });

  it("AC-12: a file that cannot be deleted is logged by code, the start goes on, and a later start removes it", async () => {
    writeFileSync(inFolder("state.lock"), "1");
    // A non-empty folder under the old file's name cannot be removed as a file.
    mkdirSync(inFolder("state.json"));
    writeFileSync(join(inFolder("state.json"), "inner"), IPV4);
    const clock = new FakeClock();
    const first = startServer(clock);

    await first.start();

    expect(first.log).toHaveBeenCalledOnce();
    expect(first.log.mock.calls[0]?.[0]).toMatch(/^[A-Z_]+$/);
    expect(JSON.stringify(first.log.mock.calls)).not.toContain(IPV4);
    expect(readdirSync(folder.directory).sort()).toEqual(
      [DATABASE_FILE, "state.json"].sort(),
    );

    folder.removeEntry("state.json");
    writeFileSync(inFolder("state.json"), "{}");
    await startServer(clock).start();

    expect(readdirSync(folder.directory)).toEqual([DATABASE_FILE]);
  });

  it("a broken configuration is logged and the sweep still runs", async () => {
    const log = vi.fn();
    const sweepNow = vi.fn(async () => {});

    await cleanUpAtStart({
      stateDirectory: () => {
        throw new Error("Invalid environment variables: X");
      },
      removeLegacyStateFiles,
      sweepNow,
      log,
    });

    expect(log).toHaveBeenCalledExactlyOnceWith("Error");
    expect(sweepNow).toHaveBeenCalledOnce();
  });
});
