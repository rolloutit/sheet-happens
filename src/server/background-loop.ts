type LoopLogger = Pick<Console, "error" | "info">;

export type BackgroundLoop = {
  start: () => void;
  stop: () => void;
};

/** Repeats `run` inside this process, `intervalMs` after the previous one ended. */
export function createBackgroundLoop({
  name,
  run,
  intervalMs,
  logger = console,
}: {
  name: string;
  run: () => Promise<unknown>;
  intervalMs: number;
  logger?: LoopLogger;
}): BackgroundLoop {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = true;

  const schedule = (delay: number) => {
    timer = setTimeout(() => void tick(), delay);
  };

  const tick = async () => {
    try {
      await run();
    } catch (error) {
      logger.error(`[${name}] In-service scheduler run failed.`, error);
    } finally {
      if (!stopped) schedule(intervalMs);
    }
  };

  return {
    start() {
      if (!stopped) return;
      stopped = false;
      schedule(0);
    },
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}

const globalForLoops = globalThis as typeof globalThis & {
  sheetHappensBackgroundLoops?: Map<string, BackgroundLoop>;
};

/** Starts the loop once per process. In development a reload replaces the one that runs. */
export function startBackgroundLoop(name: string, intervalMs: number, loop: BackgroundLoop) {
  const running = (globalForLoops.sheetHappensBackgroundLoops ??= new Map());
  if (running.has(name)) {
    if (process.env.NODE_ENV !== "development") return;
    running.get(name)?.stop();
  }

  running.set(name, loop);
  loop.start();
  console.info(
    `[${name}] In-service scheduler started with a ${intervalMs / 1_000}-second interval.`,
  );
}
