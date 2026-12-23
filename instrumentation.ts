export async function register() {
  if (
    process.env.NEXT_RUNTIME !== "nodejs" ||
    process.env.NEXT_PHASE === "phase-production-build"
  ) {
    return;
  }

  const { startNotificationScheduler } = await import("./src/server/notifications/scheduler");
  startNotificationScheduler();
  const { startFileIndexer } = await import("./src/server/search/files/scheduler");
  startFileIndexer();
}
