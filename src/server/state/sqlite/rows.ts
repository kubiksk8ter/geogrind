import "server-only";
import * as v from "valibot";
import { StateUnavailableError } from "../types";

export const integer = v.pipe(v.number(), v.safeInteger(), v.minValue(0));
export const nullableInteger = v.nullable(integer);

/** A row as SQLite returned it, checked against the shape the code expects. */
export function parseRow<T extends v.GenericSchema>(
  schema: T,
  row: unknown,
): v.InferOutput<T> {
  const result = v.safeParse(schema, row);
  if (!result.success) throw new StateUnavailableError("Invalid stored row");
  return result.output;
}

/** SQLite's primary result code of an error thrown by `node:sqlite`, null for other errors. */
export function sqliteErrorCode(error: unknown): number | null {
  if (!(error instanceof Error) || !("errcode" in error)) return null;
  const { errcode } = error;
  // Extended codes carry the primary code in the low byte.
  return typeof errcode === "number" ? errcode & 0xff : null;
}

const SQLITE_BUSY = 5;
const SQLITE_LOCKED = 6;

/** Another connection holds a lock the operation needs; trying again later can succeed. */
export function isBusy(error: unknown): boolean {
  const code = sqliteErrorCode(error);
  return code === SQLITE_BUSY || code === SQLITE_LOCKED;
}
