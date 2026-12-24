/*
 * Reads the text of one PDF, in a thread of its own: a large or damaged file can neither block the
 * app nor take it down, and `extract.ts` ends the thread when it takes too long.
 *
 * Plain JavaScript, loaded from disk as it is: the bundler does not see it (`next.config.ts` copies
 * it into the standalone build).
 */
import { parentPort, workerData } from "node:worker_threads";

import { getDocumentProxy } from "unpdf";

const { bytes, maxPages, maxLength } = workerData;

/** Fewer letters than this is a scan: at most the stamp or the page number its program has added. */
const MIN_LETTERS = 50;

try {
  const pdf = await getDocumentProxy(bytes, { verbosity: 0 });
  const scannedPages = [];
  let text = "";

  for (let number = 1; number <= Math.min(pdf.numPages, maxPages); number += 1) {
    const page = await pdf.getPage(number);
    const { items } = await page.getTextContent();
    const start = text.length;
    let previous = null;
    for (const item of items) {
      if (!("str" in item)) continue;
      if (previous && !startsWhereEnds(item, previous)) text += " ";
      text += item.hasEOL ? `${item.str}\n` : item.str;
      previous = item;
    }
    if (text.slice(start).replace(/\P{L}/gu, "").length < MIN_LETTERS) scannedPages.push(number);
    text += "\n";
    page.cleanup();
    if (text.length >= maxLength) break;
  }

  parentPort.postMessage({ status: "read", text: text.slice(0, maxLength), scannedPages });
} catch (error) {
  // Only the kind of the problem: a message could quote the file.
  parentPort.postMessage({
    status: error?.name === "PasswordException" ? "protected" : "damaged",
  });
}

/**
 * Whether two pieces are one word, as when only its first half is bold. pdf.js separates pieces that
 * follow each other with a gap, but not one drawn to the left of the last: a line drawn from right to
 * left would become a single word, and an identifier in it would no longer look like one.
 */
function startsWhereEnds(item, previous) {
  const [a, b, , , x, y] = previous.transform;
  const size = Math.hypot(a, b) || 1;
  const endX = x + (previous.width * a) / size;
  const endY = y + (previous.width * b) / size;
  return Math.hypot(item.transform[4] - endX, item.transform[5] - endY) < size / 4;
}
