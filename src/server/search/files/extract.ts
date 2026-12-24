import path from "node:path";
import { Worker } from "node:worker_threads";

const MAX_PAGES = 100;
const MAX_LENGTH = 200_000;
const MAX_MEMORY_MB = 256;
const MEMORY_CHECK_MS = 25;
const TIMEOUT_MS = 20_000;

export type ExtractedText =
  /** `scannedPages`: the numbers of those with next to no text, which may be pictures of one. */
  | { status: "read"; text: string; scannedPages: number[] }
  /** Needs a password, so its text is nobody's to read here. */
  | { status: "protected" }
  | { status: "damaged" | "timeout" | "memory" | "crashed" };

/** The text of a PDF, read in a worker thread with limits on time, memory, pages and length. */
export function extractPdfText(
  bytes: Uint8Array,
  {
    timeoutMs = TIMEOUT_MS,
    maxMemoryMb = MAX_MEMORY_MB,
  }: { timeoutMs?: number; maxMemoryMb?: number } = {},
): Promise<ExtractedText> {
  // From the working directory, like the Typst templates: right in development and in the build.
  const file = path.join(process.cwd(), "src", "server", "search", "files", "extract-worker.mjs");

  return new Promise((resolve) => {
    const worker = new Worker(/* turbopackIgnore: true */ file, {
      // A copy of just these bytes: a Buffer may be a view into a larger, shared one.
      workerData: { bytes: new Uint8Array(bytes), maxPages: MAX_PAGES, maxLength: MAX_LENGTH },
      // It reads a file somebody uploaded, and needs none of the app's secrets for that.
      env: {},
      resourceLimits: { maxOldGenerationSizeMb: maxMemoryMb },
    });
    const finish = (result: ExtractedText) => {
      clearTimeout(timer);
      clearInterval(memoryCheck);
      resolve(result);
      void worker.terminate();
    };
    const timer = setTimeout(() => finish({ status: "timeout" }), timeoutMs);
    // `resourceLimits` does not count buffers, and that is where a page is unpacked: 800 KB of PDF can
    // hold 800 MB. This answers while the thread is busy; it fails before it runs and after it ended.
    const memoryCheck = setInterval(() => {
      worker.getHeapStatistics().then(
        ({ used_heap_size: heap, external_memory: buffers }) => {
          if (heap + buffers > maxMemoryMb * 1024 * 1024) finish({ status: "memory" });
        },
        () => undefined,
      );
    }, MEMORY_CHECK_MS);

    worker.once("message", (result: ExtractedText) => finish(result));
    worker.once("error", (error) => {
      console.error("[file-index] The reader thread failed.", error);
      finish({ status: "crashed" });
    });
    worker.once("exit", () => finish({ status: "crashed" }));
  });
}
