import "server-only";
import type { AppEnv } from "../config/env";
import { createScopedStateDatabase } from "../state/createStateDatabase";
import type { Clock } from "../state/types";
import type { ClientKeyring } from "./clientKeyring";

export interface SweepJobDeps {
  clock: Clock;
  keyring: Pick<ClientKeyring, "discardIfExpired" | "validKeyId">;
  /** Read at call time, so a broken configuration fails this sweep only. */
  loadEnv(): AppEnv;
}

/**
 * Destroys an expired key, then cleans the state in one transaction: client records of other
 * keys go (all of them when no key lives) and expired data is deleted. Compacting afterwards
 * erases the fragments deleted records leave in the database file (spec 017 FR-8). Never
 * creates a key; a failure of either step fails the sweep, which is then retried as a whole.
 */
export function createSweepJob({
  clock,
  keyring,
  loadEnv,
}: SweepJobDeps): () => Promise<void> {
  return async () => {
    keyring.discardIfExpired();
    const database = createScopedStateDatabase(loadEnv(), keyring, clock);
    await database.transact(() => undefined);
    await database.compact();
  };
}
