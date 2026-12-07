// @vitest-environment node
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createStateFolder,
  createTestDatabase,
  storedRows,
} from "@/test/stateTestDatabase";
import { DATABASE_FILE } from "./sqliteStateDatabase";

const WORKER = fileURLToPath(
  new URL("../../../test/stateWorker.mjs", import.meta.url),
);
const NOW = Date.UTC(2026, 10, 9, 12);
const DAY = "2026-11-09";

let folder: ReturnType<typeof createStateFolder>;
let worker: { child: ChildProcess; exited: Promise<unknown> } | undefined;

beforeEach(() => {
  folder = createStateFolder();
});
afterEach(async () => {
  if (worker) {
    worker.child.kill("SIGKILL");
    // Windows keeps the files locked until the process has ended.
    await worker.exited;
    worker = undefined;
  }
  folder.remove();
});

function startWorker(args: string[]) {
  const child = spawn(process.execPath, [WORKER, folder.file, ...args], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  let errors = "";
  child.stdout?.on("data", (chunk) => {
    output += String(chunk);
  });
  child.stderr?.on("data", (chunk) => {
    errors += String(chunk);
  });
  const exited = new Promise<number | null>((resolve) =>
    child.on("exit", (code) => resolve(code)),
  );
  worker = { child, exited };
  const printed = (text: string) =>
    new Promise<void>((resolve, reject) => {
      const check = () => {
        if (output.includes(text)) resolve();
        else if (child.exitCode !== null) reject(new Error(errors));
        else setTimeout(check, 10);
      };
      check();
    });
  return { child, exited, printed };
}

describe("two processes on one database", () => {
  it("AC-4: concurrent changes of two processes are all counted exactly once", async () => {
    // The other process retries in a tight loop and may keep the lock past the app's 3 s wait
    // on a loaded machine; that is the busy error of AC-15, not what this test is about.
    const { database } = createTestDatabase(folder.directory, {
      lockWaitMs: 30_000,
    });
    await database.transact((tx) => tx.stats.incrementResult(DAY, "success"));
    const other = startWorker(["increment", "150", DAY]);

    for (let index = 0; index < 150; index++) {
      await database.transact((tx) => tx.stats.incrementAiCalls(DAY));
    }
    await other.printed("done");
    expect(await other.exited).toBe(0);

    expect(
      (await database.read((tx) => tx.stats.getCurrentDayData(NOW))).count,
    ).toBe(300);
  }, 60_000);

  it("AC-5: a process killed inside a write leaves the change absent and the database usable", async () => {
    const { database } = createTestDatabase(folder.directory);
    await database.transact((tx) => tx.stats.incrementAiCalls(DAY));
    const other = startWorker(["die-in-write", DAY]);
    await other.printed("ready");

    other.child.kill("SIGKILL");
    await other.exited;
    expect(existsSync(`${folder.file}-journal`)).toBe(true);

    const today = await database.read((tx) => tx.stats.getCurrentDayData(NOW));
    expect(today.count).toBe(1);
    expect(storedRows(folder.file, ["daily_result"])).toEqual([]);
    expect(readdirSync(folder.directory)).toEqual([DATABASE_FILE]);
    await database.transact((tx) => tx.stats.incrementAiCalls(DAY));
    expect(
      (await database.read((tx) => tx.stats.getCurrentDayData(NOW))).count,
    ).toBe(2);
  }, 60_000);
});
