// @vitest-environment node
import { readdirSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeClock } from "@/test/fakeClock";
import { createFakeRandomBytes } from "@/test/fakeRandomBytes";
import {
  createScopedTestDatabase,
  createStateFolder,
  storedClients,
} from "@/test/stateTestDatabase";
import { findTraces } from "@/test/traceSearch";
import { CommandLimits } from "../state/limits";
import { DATABASE_FILE } from "../state/sqlite/sqliteStateDatabase";
import { createClientKeyring } from "./clientKeyring";
import { keyIdOf } from "./pseudonym";

const IPV4 = "203.0.113.7";
const IPV6_PREFIX = "2001:0db8:0000:0000::/64";
const DAILY_CAP = 100;
const MIDNIGHT = Date.UTC(2026, 10, 10);

let folder: ReturnType<typeof createStateFolder>;

beforeEach(() => {
  folder = createStateFolder();
});
afterEach(() => folder.remove());

const storedIds = () => storedClients(folder.file).map(({ id }) => id);

/** One server process: its own keyring over the shared state folder. */
function startServer(clock: FakeClock, seed: number) {
  const random = createFakeRandomBytes(seed);
  const keyring = createClientKeyring({
    clock,
    randomBytes: random.randomBytes,
  });
  const { database } = createScopedTestDatabase(
    folder.directory,
    () => keyring.validKeyId(),
    clock,
  );
  const limits = new CommandLimits(database, clock, DAILY_CAP);
  return { keyring, database, limits, random };
}

describe("ClientScopedStateDatabase across keys", () => {
  it("spec 011 AC-11: records of the expired key are removed by the next write after midnight", async () => {
    const clock = new FakeClock(MIDNIGHT - 2_000);
    const { keyring, limits, database } = startServer(clock, 1);
    const before = keyring.pseudonymize(IPV4);
    await limits.recordHit(before);
    await limits.admit(before);

    clock.set(MIDNIGHT);
    await database.transact(({ stats }) =>
      stats.addTokens(stats.currentDay(clock.now()), 5),
    );

    expect(storedIds()).toEqual([]);
    const after = keyring.pseudonymize(IPV4);
    await limits.recordHit(after);
    expect(storedIds()).toEqual([after]);
    expect(keyIdOf(after)).not.toBe(keyIdOf(before));
  });

  it("spec 011 AC-6, AC-11: records of a previous process are removed by the first write after a restart", async () => {
    const clock = new FakeClock();
    const first = startServer(clock, 1);
    const beforeRestart = first.keyring.pseudonymize(IPV4);
    await first.limits.recordHit(beforeRestart);

    const second = startServer(clock, 2);
    const afterRestart = second.keyring.pseudonymize(IPV4);
    await second.limits.recordHit(afterRestart);

    expect(afterRestart).not.toBe(beforeRestart);
    expect(storedIds()).toEqual([afterRestart]);
  });

  it("D-4: a command straddling midnight stores nothing under its old pseudonym", async () => {
    const clock = new FakeClock(MIDNIGHT - 1);
    const { keyring, limits } = startServer(clock, 1);
    const straddling = keyring.pseudonymize(IPV4);
    await limits.recordHit(straddling);
    await limits.admit(straddling);

    clock.set(MIDNIGHT);
    expect(await limits.recordHit(straddling)).toEqual({ kind: "allowed" });
    await limits.complete(straddling);
    await limits.release(straddling);

    expect(storedIds()).toEqual([]);
  });

  it("FR-3: the daily figures and the AI block survive the purge", async () => {
    const clock = new FakeClock();
    const first = startServer(clock, 1);
    const client = first.keyring.pseudonymize(IPV4);
    await first.limits.admit(client);
    await first.limits.release(client, { retryAfterSeconds: 60 });

    const second = startServer(clock, 2);
    await second.database.transact(() => undefined);

    expect(storedIds()).toEqual([]);
    expect(
      await second.database.transact(({ stats }) => [
        stats.getCurrentDayData(clock.now()).count,
        stats.getAiBlockedUntil(clock.now()),
      ]),
    ).toEqual([1, clock.now() + 60_000]);
  });
});

describe("ClientScopedStateDatabase privacy", () => {
  it("spec 017 AC-6: the state folder holds pseudonyms only, never an IP, the IPv6 prefix or the key", async () => {
    const clock = new FakeClock();
    const { keyring, limits, random } = startServer(clock, 1);
    for (const id of [IPV4, IPV6_PREFIX]) {
      const client = keyring.pseudonymize(id);
      await limits.recordHit(client);
      await limits.admit(client);
      await limits.complete(client);
    }

    const [key = new Uint8Array()] = random.calls;
    const traces = await findTraces(folder.directory, {
      texts: [
        IPV4,
        IPV6_PREFIX,
        "2001:db8",
        "2001:0db8",
        ...(["hex", "base64", "base64url"] as const).map((encoding) =>
          Buffer.from(key).toString(encoding),
        ),
      ],
    });

    expect(traces).toEqual([]);
    expect(storedIds()).toHaveLength(2);
    expect(storedIds().every((id) => keyIdOf(id) !== null)).toBe(true);
    expect(readdirSync(folder.directory)).toEqual([DATABASE_FILE]);
  });
});
