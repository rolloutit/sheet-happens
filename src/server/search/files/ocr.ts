import { spawn } from "node:child_process";

import { pictureSize } from "./picture-size";

/** Hungarian and English, and the data that tells which way up a page is. */
const LANGUAGES = ["hun", "eng", "osd"];
/** A phone photo has 12 to 50 million pixels. Unpacked, a picture of 250 million takes 2 GB. */
const MAX_PIXELS = 60_000_000;
const MAX_PAGES = 10;
/** The longer side of an A4 page at 300 dpi. */
const PAGE_PIXELS = 3500;
/** Out of 100. What Tesseract is less sure of is mostly dirt, a line or half of a word. */
const MIN_CONFIDENCE = 50;
const COMMAND_TIMEOUT_MS = 30_000;
const FILE_TIMEOUT_MS = 120_000;
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

/** `failed`: something could not be read. What was read of the other pages is in `text`. */
export type PictureText = { text: string; failed: boolean } | "too_large";

/**
 * How to take a page apart. `any` copes with one that lies on its side. `form` expects it upright and
 * is better at an invoice, where two parties stand side by side: `any` can lose one of them.
 */
export type PageLayout = "any" | "form";
export type PageReading = {
  layout?: PageLayout;
  /** Leaves an `UNSURE_NUMBER` where it was not sure of a number, instead of nothing. */
  markUnsure?: boolean;
};

/** Stands for a number that was not read surely, so that `? 700 000` is not taken for `700 000`. */
export const UNSURE_NUMBER = "\uFFFD";

/** Reads the text in pictures: of a photo, or of some pages of a PDF. */
export type Ocr = {
  readPhoto(bytes: Uint8Array): Promise<PictureText>;
  readPages(
    bytes: Uint8Array,
    pages: readonly number[],
    reading?: PageReading,
  ): Promise<PictureText>;
};

let available = false;

/**
 * Whether this machine can read pictures. Only a yes is remembered: a no is cheap to ask again, and
 * may come from a machine that was busy for a moment.
 */
export async function isOcrAvailable(env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  if (env.OCR_DISABLED === "true") return false;
  if (available) return true;

  try {
    const [languages] = await Promise.all([
      run("tesseract", ["--list-langs"]),
      run("pdftoppm", ["-v"]),
    ]);
    const installed = languages.toString().split(/\s+/);
    available = LANGUAGES.every((language) => installed.includes(language));
  } catch {
    return false;
  }
  return available;
}

/**
 * Tesseract, on this server: a sick note is health data and goes nowhere else (`docs/ocr.md`).
 *
 * Every picture is read by a program of its own. One that is made to crash it costs that program and
 * not the app. Pictures travel through pipes, so nothing of them is written to a disk.
 */
export const tesseract: Ocr = {
  async readPhoto(bytes) {
    const size = pictureSize(bytes);
    // Without a size it is no picture that Tesseract could open either.
    if (!size) return { text: "", failed: true };
    if (size.width * size.height > MAX_PIXELS) return "too_large";

    return readAll([() => Promise.resolve(bytes)]);
  },

  readPages(bytes, pages, reading) {
    return readAll(
      pages.slice(0, MAX_PAGES).map((page) => (timeoutMs) => {
        const only = ["-f", String(page), "-l", String(page)];
        // Always this many pixels, whatever size the page says it is.
        const args = [...only, "-scale-to", String(PAGE_PIXELS), "-gray", "-png", "-"];
        return run("pdftoppm", args, { input: bytes, timeoutMs });
      }),
      reading,
    );
  },
};

async function readAll(
  pictures: readonly ((timeoutMs: number) => Promise<Uint8Array>)[],
  { layout = "any", markUnsure = false }: PageReading = {},
): Promise<PictureText> {
  const end = Date.now() + FILE_TIMEOUT_MS;
  const texts: string[] = [];
  let failed = false;

  for (const picture of pictures) {
    const timeLeft = () => Math.min(COMMAND_TIMEOUT_MS, end - Date.now());
    if (timeLeft() <= 0) return { text: texts.join("\n"), failed: true };
    try {
      const input = await picture(timeLeft());
      // `--psm 1` finds out which way up the page is: many photos are taken sideways.
      // `--psm 4` takes it for upright, with lines that go all the way across.
      const mode = layout === "form" ? "4" : "1";
      const args = ["stdin", "stdout", "-l", "hun+eng", "--psm", mode, "tsv"];
      const output = await run("tesseract", args, { input, timeoutMs: Math.max(1, timeLeft()) });
      texts.push(readTsv(output.toString(), { markUnsure }));
    } catch {
      // No message is logged: Tesseract's could quote the file.
      failed = true;
    }
  }

  return { text: texts.join("\n"), failed };
}

/** The words Tesseract is sure of. A row is twelve columns, the last two the confidence and the word. */
export function readTsv(tsv: string, { markUnsure = false } = {}): string {
  return tsv
    .split("\n")
    .slice(1)
    .map((row) => row.split("\t"))
    .filter((columns) => columns.length === 12)
    .map((columns) => {
      const word = columns[11]!.trim();
      const isSure = Number(columns[10]) >= MIN_CONFIDENCE;
      // A 1 that stands alone is often taken for one of these, and surely so.
      if (markUnsure && (/^[|lI]$/.test(word) || (!isSure && /\d/.test(word))))
        return UNSURE_NUMBER;
      return isSure ? word : "";
    })
    .filter(Boolean)
    .join(" ");
}

/**
 * Runs a program with limits: on its time, its memory where the system knows such a limit (Linux), and
 * behind the app in the queue for the processor. It gets none of the app's secrets.
 */
function run(
  command: string,
  args: readonly string[],
  { input, timeoutMs = COMMAND_TIMEOUT_MS }: { input?: Uint8Array; timeoutMs?: number } = {},
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    // The command and its arguments are passed on as they are; the shell never parses them.
    const limited = 'ulimit -v 1500000 2>/dev/null; exec nice -n 10 "$@"';
    const child = spawn("/bin/sh", ["-c", limited, "sh", command, ...args], {
      env: {
        NODE_ENV: process.env.NODE_ENV,
        PATH: process.env.PATH,
        // One core: a second one is hardly faster, and the app needs it.
        OMP_THREAD_LIMIT: "1",
        ...(process.env.TESSDATA_PREFIX && { TESSDATA_PREFIX: process.env.TESSDATA_PREFIX }),
      },
      stdio: ["pipe", "pipe", "ignore"],
      timeout: timeoutMs,
      killSignal: "SIGKILL",
    });
    const output: Buffer[] = [];
    let length = 0;

    child.stdout.on("data", (chunk: Buffer) => {
      output.push(chunk);
      length += chunk.length;
      if (length > MAX_OUTPUT_BYTES) child.kill("SIGKILL");
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve(Buffer.concat(output));
      else reject(new Error(`${command} ended with ${code ?? "a signal"}.`));
    });
    // It may end before it has read everything; how it ended is what counts.
    child.stdin.on("error", () => undefined);
    child.stdin.end(input);
  });
}
