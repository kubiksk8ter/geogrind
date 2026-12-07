// @vitest-environment node
import { readFileSync } from "node:fs";
import * as v from "valibot";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { metricsResponseSchema, noResults } from "@/shared/metricsContract";
import { FakeClock } from "@/test/fakeClock";
import {
  createScopedTestDatabase,
  createStateFolder,
} from "@/test/stateTestDatabase";
import type { AppEnv } from "../config/env";
import { formatPseudonym } from "../privacy/pseudonym";
import { CommandLimits } from "../state/limits";
import { StateUnavailableError } from "../state/types";
import { InMemoryAiFigures } from "./ai/aiFigures";
import { CommandWindow } from "./app/commandWindow";
import { InMemoryServiceStatus } from "./app/serviceStatus";
import { createMetricsHandler } from "./metricsHandler";

const ORIGIN = "https://geogrind.example";
const ENV: AppEnv = {
  groqApiKey: "test-key-not-real",
  groqModel: "test-model",
  geocoderUrl: "https://geocoder.example",
  geocoderContact: undefined,
  clientIpHeader: "x-real-ip",
  appOrigins: [ORIGIN],
  stateDir: ".data",
  dailyCap: 500,
};

const LIVE = "liveKey0";
const CLIENT = formatPseudonym(LIVE, "aaaaaaaaaaaaaaaa");

let folder: ReturnType<typeof createStateFolder>;
beforeEach(() => {
  folder = createStateFolder();
});
afterEach(() => folder.remove());

function setup() {
  const clock = new FakeClock(Date.UTC(2026, 10, 13, 12));
  const { database } = createScopedTestDatabase(
    folder.directory,
    () => LIVE,
    clock,
  );
  /** Stores the figures of the current day. */
  const seed = (figures: {
    count?: number;
    tokens?: number;
    success?: number;
    error?: number;
  }) =>
    database.transact(({ stats }) => {
      const day = stats.currentDay(clock.now());
      for (let i = 0; i < (figures.count ?? 0); i++)
        stats.incrementAiCalls(day);
      stats.addTokens(day, figures.tokens ?? 0);
      for (let i = 0; i < (figures.success ?? 0); i++) {
        stats.incrementResult(day, "success");
      }
      for (let i = 0; i < (figures.error ?? 0); i++) {
        stats.incrementResult(day, "error");
      }
    });
  const fileBytes = () => readFileSync(folder.file);
  const figures = new InMemoryAiFigures();
  const commandWindow = new CommandWindow({ clock });
  const nominatim = new InMemoryServiceStatus();
  const log = vi.fn();
  const state = { loadEnv: () => ENV };
  const handle = createMetricsHandler({
    loadEnv: () => state.loadEnv(),
    createServices: () => ({
      database,
      validKeyId: () => LIVE,
      figures,
      commandWindow,
      nominatim,
      clock,
    }),
    log,
  });
  const send = (headers: Record<string, string>, method = "GET") =>
    handle(
      new Request("https://geogrind.example/api/metrics", { method, headers }),
    );
  const get = (headers: Record<string, string> = {}, method = "GET") =>
    send({ "sec-fetch-site": "same-origin", ...headers }, method);
  return {
    clock,
    database,
    seed,
    fileBytes,
    figures,
    commandWindow,
    nominatim,
    log,
    state,
    get,
    send,
  };
}

const body = async (response: Response) => await response.json();

describe("GET /api/metrics", () => {
  it("AC-10, AC-11: a fresh start has the model and the cap and no other figures", async () => {
    const { get } = setup();

    const response = await get();

    expect(response.status).toBe(200);
    const parsed = v.parse(metricsResponseSchema, await body(response));
    expect(parsed).toMatchObject({
      ok: true,
      metrics: {
        ai: {
          model: "test-model",
          dailyCap: { used: 0, cap: 500, resetsAt: Date.UTC(2026, 10, 14) },
          dailyTokens: 0,
          lastRequest: null,
          limits: null,
        },
      },
    });
  });

  it("AC-9: shows the counter of the day and the cap, also when reached", async () => {
    const { get, seed, clock } = setup();
    await seed({ count: 500, tokens: 270 });

    const parsed = await body(await get());

    expect(parsed.metrics.ai.dailyCap).toMatchObject({ used: 500, cap: 500 });
    expect(parsed.metrics.ai.dailyTokens).toBe(270);
    expect(parsed.metrics.serverNow).toBe(clock.now());
  });

  it("AC-9, AC-4: after UTC midnight the counters read 0 without a write", async () => {
    const { get, seed, clock, fileBytes } = setup();
    await seed({ count: 37, tokens: 270, success: 37 });
    const before = fileBytes();
    clock.set(Date.UTC(2026, 10, 14, 0, 0, 5));

    const parsed = await body(await get());

    expect(parsed.metrics.ai.dailyCap.used).toBe(0);
    expect(parsed.metrics.ai.dailyTokens).toBe(0);
    expect(parsed.metrics.app.results).toEqual(noResults());
    expect(fileBytes().equals(before)).toBe(true);
  });

  it("FR-14, AC-15: the answer holds no secrets, no content and no address", async () => {
    const { get } = setup();

    const text = JSON.stringify(await body(await get()));

    expect(text).not.toContain(ENV.groqApiKey);
    expect(text).not.toContain("203.0.113.7");
    expect(text).not.toContain(ENV.stateDir);
  });

  it("AC-13: reading touches neither the limits nor the state", async () => {
    const { get, database, seed, fileBytes } = setup();
    await seed({ count: 3, success: 2 });
    const transact = vi.spyOn(database, "transact");
    const before = fileBytes();

    await get();
    await get();

    expect(transact).not.toHaveBeenCalled();
    expect(fileBytes().equals(before)).toBe(true);
  });

  it("FR-15: every answer is uncached and has no cross-origin headers", async () => {
    const { get } = setup();

    const headers = (await get()).headers;

    expect(headers.get("cache-control")).toBe("no-store");
    expect(headers.get("access-control-allow-origin")).toBeNull();
  });

  it("AC-16: accepts a same-origin request that carries an allowed Origin", async () => {
    const { get } = setup();

    expect((await get({ origin: ORIGIN })).status).toBe(200);
  });

  it.each([
    ["a foreign fetch site", { "sec-fetch-site": "cross-site" }],
    ["a same-site fetch site", { "sec-fetch-site": "same-site" }],
    ["a missing fetch site (curl)", {}],
    [
      "a foreign Origin",
      { "sec-fetch-site": "same-origin", origin: "https://evil.example" },
    ],
  ])("AC-16: rejects %s without figures", async (_name, headers) => {
    const { send } = setup();

    const response = await send(headers);

    expect(response.status).toBe(403);
    expect(await body(response)).toEqual({
      ok: false,
      error: { code: "invalid_request" },
    });
  });

  it.each(["POST", "PUT", "PATCH", "DELETE"])(
    "AC-16: %s is rejected with 405 and the same shape",
    async (method) => {
      const { get } = setup();

      const response = await get({}, method);

      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("GET");
      expect(await body(response)).toEqual({
        ok: false,
        error: { code: "invalid_request" },
      });
    },
  );

  it("AC-14: an unreadable state file gives the generic error", async () => {
    const { get, database, log } = setup();
    vi.spyOn(database, "read").mockRejectedValue(
      new StateUnavailableError("corrupt /secret/path"),
    );

    const response = await get();

    expect(response.status).toBe(500);
    expect(await body(response)).toEqual({
      ok: false,
      error: { code: "error" },
    });
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({
        code: "error",
        cause: "StateUnavailableError",
      }),
    );
    expect(JSON.stringify(log.mock.calls)).not.toContain("/secret/path");
  });
});

describe("GET /api/metrics, application group", () => {
  it("AC-12: a fresh start has no results, unknown hour figures, 0 in progress and unknown Nominatim", async () => {
    const { get, clock } = setup();

    const parsed = v.parse(metricsResponseSchema, await body(await get()));

    expect(parsed.ok && parsed.metrics.app).toEqual({
      results: noResults(),
      window: {
        startedAt: clock.now(),
        durationMs: 3_600_000,
        bucketMs: 300_000,
      },
      load: {
        lastMinute: 0,
        lastHour: null,
        activeClients: null,
        inProgress: 0,
      },
      latency: null,
      services: { nominatim: null },
    });
  });

  it("AC-2: shows today's results from the state file", async () => {
    const { get, seed } = setup();
    await seed({ count: 7, success: 6, error: 1 });

    const { metrics } = await body(await get());

    expect(metrics.app.results).toEqual({
      ...noResults(),
      success: 6,
      error: 1,
    });
  });

  it("AC-6: one command in progress shows 1 and returns to 0 when it ends", async () => {
    const { get, database, clock } = setup();
    const limits = new CommandLimits(database, clock, ENV.dailyCap);
    await limits.recordHit(CLIENT);
    await limits.admit(CLIENT);

    expect((await body(await get())).metrics.app.load.inProgress).toBe(1);

    await limits.complete(CLIENT);

    expect((await body(await get())).metrics.app.load.inProgress).toBe(0);
  });

  it("AC-6, AC-10: carries the window figures and the Nominatim state from memory", async () => {
    const { get, commandWindow, nominatim } = setup();
    commandWindow.record({
      result: "success",
      durationMs: 640,
      clientId: "203.0.113.7",
    });
    nominatim.report(false);

    const { metrics } = await body(await get());

    expect(metrics.app.load).toMatchObject({
      lastMinute: 1,
      lastHour: 1,
      activeClients: 1,
    });
    expect(metrics.app.latency).toMatchObject({ count: 1, medianMs: 640 });
    expect(metrics.app.services).toEqual({ nominatim: false });
  });

  it("AC-7: no client address appears in the answer", async () => {
    const { get, commandWindow, database, clock } = setup();
    commandWindow.record({
      result: "success",
      durationMs: 1,
      clientId: "203.0.113.7",
    });
    await new CommandLimits(database, clock, ENV.dailyCap).admit(CLIENT);

    const text = JSON.stringify(await body(await get()));

    expect(text).not.toContain("203.0.113.7");
    expect(text).not.toContain(CLIENT);
    expect(text).not.toContain(LIVE);
  });

  it("AC-15: a foreign origin gets no figures of the group", async () => {
    const { send } = setup();

    const response = await send({ "sec-fetch-site": "cross-site" });

    expect(response.status).toBe(403);
    expect(JSON.stringify(await body(response))).not.toContain("app");
  });
});
