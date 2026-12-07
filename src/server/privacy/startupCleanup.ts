export interface StartupCleanupDeps {
  /** The state folder; may throw on a broken configuration. */
  stateDirectory(): string;
  removeLegacyStateFiles(
    directory: string,
    log: (code: string) => void,
  ): Promise<void>;
  /** The key-expiry sweep run now; never rejects, retries a failure itself. */
  sweepNow(): Promise<void>;
  /** Receives error codes and names only. */
  log(code: string): void;
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "unknown";
}

/**
 * What the server does at start before it serves requests: first the files of the old JSON
 * store go, then client data a previous run left in the database is deleted and erased.
 * Nothing here may stop the server from starting.
 */
export async function cleanUpAtStart(deps: StartupCleanupDeps): Promise<void> {
  try {
    await deps.removeLegacyStateFiles(deps.stateDirectory(), deps.log);
  } catch (error) {
    deps.log(errorName(error));
  }
  try {
    await deps.sweepNow();
  } catch (error) {
    deps.log(errorName(error));
  }
}
