import { prune } from "../state/prune";
import type {
  ClientRepository,
  StateDatabase,
  StateReader,
  StateTransaction,
} from "../state/stateDatabase";
import type { Clock } from "../state/types";
import { keyIdOf } from "./pseudonym";

/**
 * Client records of the live key only. A client id that is a pseudonym of another key (a
 * command still in flight when the key expired) is neither read nor written, so no such row
 * appears after the cleanup; anything that is not a pseudonym goes on and is rejected.
 */
function liveKeyClients(
  clients: ClientRepository,
  validKeyId: string | null,
): ClientRepository {
  const ofOtherKey = (clientId: string) => {
    const keyId = keyIdOf(clientId);
    return keyId !== null && keyId !== validKeyId;
  };
  return {
    getHitsSince: (clientId, since) =>
      ofOtherKey(clientId)
        ? { count: 0, oldest: null }
        : clients.getHitsSince(clientId, since),
    addHit: (clientId, at) => {
      if (!ofOtherKey(clientId)) clients.addHit(clientId, at);
    },
    getLiveLimits: (clientId, now) =>
      ofOtherKey(clientId) ? {} : clients.getLiveLimits(clientId, now),
    startInflight: (clientId, until) => {
      if (!ofOtherKey(clientId)) clients.startInflight(clientId, until);
    },
    clearInflight: (clientId) => {
      if (!ofOtherKey(clientId)) clients.clearInflight(clientId);
    },
    completeWithCooldown: (clientId, until) => {
      if (!ofOtherKey(clientId)) clients.completeWithCooldown(clientId, until);
    },
    getInflightCount: (now, keyId) => clients.getInflightCount(now, keyId),
    deleteExpired: (now) => clients.deleteExpired(now),
    deleteOtherKeys: (keyId) => clients.deleteOtherKeys(keyId),
  };
}

/**
 * The state database as the app uses it: every write first deletes the client records of
 * other or expired keys (all of them when no key lives) and everything that expired, so client
 * data lives no longer than the limits and the key need (spec 011, spec 017 FR-5).
 */
export class ClientScopedStateDatabase implements StateDatabase {
  constructor(
    private readonly database: StateDatabase,
    /** keyId of the live key, asked at the moment of the write; must never create a key. */
    private readonly validKeyId: () => string | null,
    private readonly clock: Clock,
  ) {}

  transact<T>(fn: (tx: StateTransaction) => T): Promise<T> {
    return this.database.transact((tx) => {
      const validKeyId = this.validKeyId();
      tx.clients.deleteOtherKeys(validKeyId);
      prune(tx, this.clock.now());
      return fn({
        clients: liveKeyClients(tx.clients, validKeyId),
        stats: tx.stats,
      });
    });
  }

  read<T>(fn: (tx: StateReader) => T): Promise<T> {
    return this.database.read(fn);
  }

  compact(): Promise<void> {
    return this.database.compact();
  }
}
