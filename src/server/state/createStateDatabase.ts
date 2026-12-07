import "server-only";
import { resolve } from "node:path";
import type { AppEnv } from "../config/env";
import type { ClientKeyring } from "../privacy/clientKeyring";
import { ClientScopedStateDatabase } from "../privacy/clientScopedStateDatabase";
import { SqliteStateDatabase } from "./sqlite/sqliteStateDatabase";
import type { StateDatabase } from "./stateDatabase";
import type { Clock } from "./types";

/** The configured state folder as an absolute path. */
export function stateDirectory({ stateDir }: AppEnv): string {
  // A runtime data folder, not a source file: it must not make Turbopack trace the project.
  return resolve(/* turbopackIgnore: true */ process.cwd(), stateDir);
}

/** The database of the configured state folder; instances on one folder share the file. */
export function createStateDatabase(env: AppEnv): StateDatabase {
  return new SqliteStateDatabase({
    directory: stateDirectory(env),
    log: (line) => console.warn("[state]", line),
  });
}

/** The database as the app uses it: client records of the live key only, housekeeping first. */
export function createScopedStateDatabase(
  env: AppEnv,
  keyring: Pick<ClientKeyring, "validKeyId">,
  clock: Clock,
): StateDatabase {
  return new ClientScopedStateDatabase(
    createStateDatabase(env),
    () => keyring.validKeyId(),
    clock,
  );
}
