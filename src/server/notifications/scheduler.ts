import {
  createBackgroundLoop,
  startBackgroundLoop,
  type BackgroundLoop,
} from "@/src/server/background-loop";

import { runNotificationDispatcher } from "./dispatcher";

export const NOTIFICATION_SCHEDULER_INTERVAL_MS = 15_000;

const NAME = "notifications";

export function createNotificationScheduler(
  input: {
    run?: () => Promise<unknown>;
    intervalMs?: number;
    logger?: Pick<Console, "error" | "info">;
  } = {},
): BackgroundLoop {
  return createBackgroundLoop({
    name: NAME,
    run: input.run ?? runNotificationDispatcher,
    intervalMs: input.intervalMs ?? NOTIFICATION_SCHEDULER_INTERVAL_MS,
    logger: input.logger,
  });
}

export function startNotificationScheduler() {
  if (process.env.NOTIFICATION_SCHEDULER_DISABLED === "true") {
    return;
  }

  startBackgroundLoop(NAME, NOTIFICATION_SCHEDULER_INTERVAL_MS, createNotificationScheduler());
}
