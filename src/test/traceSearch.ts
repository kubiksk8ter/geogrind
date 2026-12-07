import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

export interface TraceNeedles {
  /** Searched as Latin-1/UTF-8 bytes (the needles are ASCII). */
  texts?: Iterable<string>;
  /** Searched as decimal text and as 6- and 8-byte big-endian integers (SQLite record format). */
  integers?: Iterable<number>;
}

function textsByLength(needles: Iterable<string>): Map<number, Set<string>> {
  const byLength = new Map<number, Set<string>>();
  for (const needle of needles) {
    const set = byLength.get(needle.length) ?? new Set<string>();
    set.add(needle);
    byLength.set(needle.length, set);
  }
  return byLength;
}

function findTexts(
  bytes: Buffer,
  byLength: Map<number, Set<string>>,
): string[] {
  const found: string[] = [];
  for (const [length, set] of byLength) {
    for (let offset = 0; offset + length <= bytes.length; offset++) {
      const window = bytes.toString("latin1", offset, offset + length);
      if (set.has(window)) found.push(window);
    }
  }
  return found;
}

function findIntegers(bytes: Buffer, integers: Set<number>): string[] {
  const found: string[] = [];
  for (let offset = 0; offset + 6 <= bytes.length; offset++) {
    const sixBytes = bytes.readUIntBE(offset, 6);
    if (integers.has(sixBytes)) found.push(`int48:${sixBytes}`);
    if (offset + 8 > bytes.length) continue;
    const eightBytes = Number(bytes.readBigInt64BE(offset));
    if (integers.has(eightBytes)) found.push(`int64:${eightBytes}`);
  }
  return found;
}

/**
 * Searches the raw bytes of every file in `directory` (database, journal, temporary files)
 * and returns each needle found as `<file>: <needle>`; an empty list means no trace.
 */
export async function findTraces(
  directory: string,
  { texts = [], integers = [] }: TraceNeedles,
): Promise<string[]> {
  const integerSet = new Set(integers);
  const byLength = textsByLength([
    ...texts,
    ...[...integerSet].map((value) => String(value)),
  ]);
  const found: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const bytes = await readFile(join(directory, entry.name));
    const hits = [
      ...findTexts(bytes, byLength),
      ...findIntegers(bytes, integerSet),
    ];
    found.push(...hits.map((hit) => `${entry.name}: ${hit}`));
  }
  return found;
}
