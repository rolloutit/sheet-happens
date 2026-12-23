import path from "node:path";
import { Worker } from "node:worker_threads";

const MAX_PAGES = 100;
const MAX_LENGTH = 200_000;
const MAX_HEAP_MB = 256;
const TIMEOUT_MS = 20_000;

export type ExtractedText =
  | { status: "read"; text: string }
  /** Needs a password, so its text is nobody's to read here. */
  | { status: "protected" }
  | { status: "damaged" | "timeout" | "crashed" };

/** The text of a PDF, read in a worker thread with limits on time, memory, pages and length. */
export function extractPdfText(
  bytes: Uint8Array,
  { timeoutMs = TIMEOUT_MS }: { timeoutMs?: number } = {},
): Promise<ExtractedText> {
  // From the working directory, like the Typst templates: right in development and in the build.
  const file = path.join(process.cwd(), "src", "server", "search", "files", "extract-worker.mjs");

  return new Promise((resolve) => {
    const worker = new Worker(/* turbopackIgnore: true */ file, {
      // A copy of just these bytes: a Buffer may be a view into a larger, shared one.
      workerData: { bytes: new Uint8Array(bytes), maxPages: MAX_PAGES, maxLength: MAX_LENGTH },
      // It reads a file somebody uploaded, and needs none of the app's secrets for that.
      env: {},
      resourceLimits: { maxOldGenerationSizeMb: MAX_HEAP_MB },
    });
    const finish = (result: ExtractedText) => {
      clearTimeout(timer);
      resolve(result);
      void worker.terminate();
    };
    const timer = setTimeout(() => finish({ status: "timeout" }), timeoutMs);

    worker.once("message", (result: ExtractedText) => finish(result));
    worker.once("error", (error) => {
      console.error("[file-index] The reader thread failed.", error);
      finish({ status: "crashed" });
    });
    worker.once("exit", () => finish({ status: "crashed" }));
  });
}
