import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";

/** The files of the JSON state store before spec 017; nothing else in the folder is touched. */
const LEGACY_FILES = ["state.json", "state.lock"];
const LEGACY_TEMPORARY_FILE = /^state\.json\.\d+\.tmp$/;

const isLegacy = (name: string) =>
  LEGACY_FILES.includes(name) || LEGACY_TEMPORARY_FILE.test(name);

/** The error code only (e.g. EPERM), never a path or file content. */
function codeOf(error: unknown): string {
  if (
    error instanceof Error &&
    "code" in error &&
    typeof error.code === "string"
  ) {
    return error.code;
  }
  return error instanceof Error ? error.name : "unknown";
}

/**
 * Deletes the old state file, its lock file and leftover temporary copies without reading them
 * (spec 017 FR-9). Each file is tried on its own; a failure is logged and never rejects, so the
 * server starts anyway and the next start tries again.
 */
export async function removeLegacyStateFiles(
  directory: string,
  log: (code: string) => void,
): Promise<void> {
  let names: string[];
  try {
    names = await readdir(directory);
  } catch (error) {
    // No folder yet means nothing to delete.
    if (codeOf(error) !== "ENOENT") log(codeOf(error));
    return;
  }
  await Promise.all(
    names.filter(isLegacy).map(async (name) => {
      try {
        await rm(join(directory, name), { force: true });
      } catch (error) {
        log(codeOf(error));
      }
    }),
  );
}
