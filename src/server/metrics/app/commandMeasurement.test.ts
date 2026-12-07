// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeClock } from "@/test/fakeClock";
import {
  createStateFolder,
  createTestDatabase,
  storedRows,
} from "@/test/stateTestDatabase";
import { ConfigError } from "../../config/env";
import type { StateDatabase } from "../../state/stateDatabase";
import { StateUnavailableError } from "../../state/types";
import { createCommandMeasurement } from "./commandMeasurement";
import { CommandWindow } from "./commandWindow";

const folders: ReturnType<typeof createStateFolder>[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) folder.remove();
});

function setup() {
  const folder = createStateFolder();
  folders.push(folder);
  const clock = new FakeClock();
  const { database } = createTestDatabase(folder.directory);
  const window = new CommandWindow({ clock });
  const log = vi.fn();
  const state: { openDatabase: () => StateDatabase } = {
    openDatabase: () => database,
  };
  const measurement = createCommandMeasurement({
    window,
    openDatabase: () => state.openDatabase(),
    clock,
    log,
  });
  const results = async () =>
    (await database.read(({ stats }) => stats.getCurrentDayData(clock.now())))
      .results;
  return { clock, folder, database, window, log, state, measurement, results };
}

const entry = {
  result: "success",
  durationMs: 420,
  clientId: "liveKey0~aaaaaaaaaaaaaaaa",
} as const;

describe("command measurement", () => {
  it("AC-2: adds the result to today's counts and to the window", async () => {
    const { measurement, results, window } = setup();

    measurement(entry);
    measurement({ ...entry, result: "not_found" });

    await vi.waitFor(async () =>
      expect(await results()).toMatchObject({ success: 1, not_found: 1 }),
    );
    expect(window.summary().latency).toMatchObject({ count: 2 });
  });

  it("AC-7: the stored figures hold no client identifier", async () => {
    const { measurement, results, folder } = setup();

    measurement(entry);

    await vi.waitFor(async () => expect((await results()).success).toBe(1));
    expect(storedRows(folder.file, ["client", "client_hit"])).toEqual([]);
    expect(
      JSON.stringify(storedRows(folder.file, ["daily_stats", "daily_result"])),
    ).not.toContain("liveKey0");
  });

  it("NFR-6: a failing store is swallowed and logged as a code only; the window still counts", async () => {
    const { measurement, database, window, log } = setup();
    vi.spyOn(database, "transact").mockRejectedValue(
      new StateUnavailableError("secret path /data/geogrind.db"),
    );

    expect(() => measurement(entry)).not.toThrow();

    await vi.waitFor(() =>
      expect(log).toHaveBeenCalledWith("StateUnavailableError"),
    );
    expect(window.summary().load.lastHour).toBe(1);
    expect(JSON.stringify(log.mock.calls)).not.toContain("/data");
  });

  it("NFR-6: a broken configuration is swallowed and logged as a code only", () => {
    const { measurement, state, log } = setup();
    state.openDatabase = () => {
      throw new ConfigError("Invalid environment variables: X");
    };

    expect(() => measurement(entry)).not.toThrow();
    expect(log).toHaveBeenCalledExactlyOnceWith("Error");
  });
});
