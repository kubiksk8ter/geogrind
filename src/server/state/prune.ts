import type { StateTransaction } from "./stateDatabase";

/** Housekeeping at the start of every write: expired client data, AI block and old days go. */
export function prune(tx: StateTransaction, now: number): void {
  tx.clients.deleteExpired(now);
  tx.stats.deleteExpired(now);
}
