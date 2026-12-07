// A second OS process on the state database, for the cross-process tests of spec 017 (AC-4,
// AC-5). Plain JavaScript, so it runs on Node without the app's build; it uses the app's
// connection settings and the same kind of statements.
//
//   node stateWorker.mjs <file> increment <count> <day>   counts <count> AI calls, one per transaction
//   node stateWorker.mjs <file> die-in-write <day>        starts a large write, prints "ready", waits to be killed
import { DatabaseSync } from "node:sqlite";

const [file, mode, ...args] = process.argv.slice(2);

const PRAGMAS =
  "PRAGMA journal_mode = DELETE; PRAGMA secure_delete = ON; PRAGMA foreign_keys = ON; " +
  "PRAGMA temp_store = MEMORY; PRAGMA synchronous = EXTRA;";

const pause = (milliseconds) =>
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);

const isBusy = (error) => [5, 6].includes((error?.errcode ?? 0) & 0xff);

/** Runs `change` in one BEGIN IMMEDIATE transaction on a fresh connection; busy means try again. */
function transact(change) {
  for (;;) {
    let db;
    try {
      db = new DatabaseSync(file, { timeout: 0 });
      db.exec(PRAGMAS);
      db.exec("BEGIN IMMEDIATE");
      change(db);
      db.exec("COMMIT");
      return;
    } catch (error) {
      if (!isBusy(error)) throw error;
      pause(2);
    } finally {
      db?.close();
    }
  }
}

if (mode === "increment") {
  const [count, day] = args;
  for (let index = 0; index < Number(count); index++) {
    transact((db) =>
      db
        .prepare(
          `INSERT INTO daily_stats (day, ai_calls) VALUES (?, 1)
           ON CONFLICT (day) DO UPDATE SET ai_calls = ai_calls + 1`,
        )
        .run(day),
    );
  }
  process.stdout.write("done\n");
} else if (mode === "die-in-write") {
  const [day] = args;
  const db = new DatabaseSync(file, { timeout: 0 });
  db.exec(PRAGMAS);
  // A tiny cache makes the write spill into the database file before it commits.
  db.exec("PRAGMA cache_size = 2; BEGIN IMMEDIATE");
  db.prepare(
    "UPDATE daily_stats SET ai_calls = ai_calls + 1000 WHERE day = ?",
  ).run(day);
  const insert = db.prepare(
    "INSERT INTO daily_result (day, result, count) VALUES (?, ?, ?)",
  );
  for (let index = 0; index < 3_000; index++) {
    insert.run(day, `unfinished_${index}`, index);
  }
  process.stdout.write("ready\n");
  setInterval(() => {}, 60_000);
} else {
  throw new Error("unknown mode");
}
