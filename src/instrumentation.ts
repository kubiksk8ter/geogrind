/**
 * Runs once when the server starts, before it serves requests: removes the files of the old
 * JSON state store, then cleans client data a previous run left in the database (its key is
 * gone, so nothing there can be matched any more).
 */
export async function register(): Promise<void> {
  // The cleanup needs the file system; the Edge runtime has none.
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const log = (code: string) => console.warn("[privacy]", code);
  try {
    const [{ getEnv }, { stateDirectory }, legacy, startup, shared] =
      await Promise.all([
        import("./server/config/env"),
        import("./server/state/createStateDatabase"),
        import("./server/privacy/legacyStateFiles"),
        import("./server/privacy/startupCleanup"),
        import("./server/privacy/shared"),
      ]);
    await startup.cleanUpAtStart({
      stateDirectory: () => stateDirectory(getEnv()),
      removeLegacyStateFiles: legacy.removeLegacyStateFiles,
      sweepNow: () => shared.sharedKeyExpirySweeper().sweepNow(),
      log,
    });
  } catch (error) {
    // A failed cleanup must never stop the server from starting.
    log(error instanceof Error ? error.name : "unknown");
  }
}
