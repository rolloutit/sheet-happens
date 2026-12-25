import { createBackgroundLoop, startBackgroundLoop } from "@/src/server/background-loop";

import { runFileIndexer } from "./indexer";

const NAME = "file-index";
const INTERVAL_MS = 15_000;

/** Beside the notification scheduler and not inside it: a slow file must not hold up a reminder. */
export function startFileIndexer() {
  if (process.env.FILE_INDEX_DISABLED === "true") return;

  startBackgroundLoop(
    NAME,
    INTERVAL_MS,
    createBackgroundLoop({ name: NAME, run: runFileIndexer, intervalMs: INTERVAL_MS }),
  );
}
