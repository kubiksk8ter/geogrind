import "server-only";
import type { DatabaseSync } from "node:sqlite";
import * as v from "valibot";
import { keyIdOf } from "../../../privacy/pseudonym";
import { RATE_LIMIT_WINDOW_MS } from "../../rules";
import type { ClientRepository } from "../../stateDatabase";
import { StateUnavailableError } from "../../types";
import { integer, nullableInteger, parseRow } from "../rows";

const hitsRow = v.object({ count: integer, oldest: nullableInteger });
const limitsRow = v.object({
  cooldown_until: nullableInteger,
  inflight_until: nullableInteger,
});
const countRow = v.object({ count: integer });

/** The key period of a client id; anything but a pseudonym never reaches the database. */
function keyIdOrThrow(clientId: string): string {
  const keyId = keyIdOf(clientId);
  if (keyId === null) throw new StateUnavailableError("Not a pseudonym");
  return keyId;
}

export class SqliteClientRepository implements ClientRepository {
  constructor(private readonly db: DatabaseSync) {}

  getHitsSince(clientId: string, since: number) {
    keyIdOrThrow(clientId);
    const row = this.db
      .prepare(
        "SELECT count(*) AS count, min(at) AS oldest FROM client_hit WHERE client_id = ? AND at > ?",
      )
      .get(clientId, since);
    return parseRow(hitsRow, row);
  }

  addHit(clientId: string, at: number): void {
    const keyId = keyIdOrThrow(clientId);
    this.db
      .prepare(
        "INSERT INTO client (id, key_id) VALUES (?, ?) ON CONFLICT (id) DO NOTHING",
      )
      .run(clientId, keyId);
    this.db
      .prepare("INSERT INTO client_hit (at, client_id) VALUES (?, ?)")
      .run(at, clientId);
  }

  getLiveLimits(clientId: string, now: number) {
    keyIdOrThrow(clientId);
    const row = this.db
      .prepare("SELECT cooldown_until, inflight_until FROM client WHERE id = ?")
      .get(clientId);
    if (row === undefined) return {};
    const { cooldown_until, inflight_until } = parseRow(limitsRow, row);
    return {
      ...(cooldown_until !== null &&
        cooldown_until > now && { cooldownUntil: cooldown_until }),
      ...(inflight_until !== null &&
        inflight_until > now && { inflightUntil: inflight_until }),
    };
  }

  startInflight(clientId: string, until: number): void {
    const keyId = keyIdOrThrow(clientId);
    this.db
      .prepare(
        `INSERT INTO client (id, key_id, inflight_until) VALUES (?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET inflight_until = excluded.inflight_until`,
      )
      .run(clientId, keyId, until);
  }

  clearInflight(clientId: string): void {
    keyIdOrThrow(clientId);
    this.db
      .prepare("UPDATE client SET inflight_until = NULL WHERE id = ?")
      .run(clientId);
  }

  completeWithCooldown(clientId: string, until: number): void {
    const keyId = keyIdOrThrow(clientId);
    this.db
      .prepare(
        `INSERT INTO client (id, key_id, cooldown_until) VALUES (?, ?, ?)
         ON CONFLICT (id) DO UPDATE
           SET cooldown_until = excluded.cooldown_until, inflight_until = NULL`,
      )
      .run(clientId, keyId, until);
  }

  getInflightCount(now: number, validKeyId: string | null): number {
    if (validKeyId === null) return 0;
    const row = this.db
      .prepare(
        "SELECT count(*) AS count FROM client WHERE key_id = ? AND inflight_until > ?",
      )
      .get(validKeyId, now);
    return parseRow(countRow, row).count;
  }

  deleteExpired(now: number): void {
    this.db
      .prepare("DELETE FROM client_hit WHERE at <= ?")
      .run(now - RATE_LIMIT_WINDOW_MS);
    this.db
      .prepare(
        `DELETE FROM client
         WHERE (cooldown_until IS NULL OR cooldown_until <= ?)
           AND (inflight_until IS NULL OR inflight_until <= ?)
           AND NOT EXISTS (SELECT 1 FROM client_hit WHERE client_hit.client_id = client.id)`,
      )
      .run(now, now);
  }

  deleteOtherKeys(validKeyId: string | null): void {
    if (validKeyId === null) {
      this.db.prepare("DELETE FROM client").run();
      return;
    }
    this.db.prepare("DELETE FROM client WHERE key_id <> ?").run(validKeyId);
  }
}
