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

try {
  const pdf = await getDocumentProxy(bytes, { verbosity: 0 });
  let text = "";

  for (let number = 1; number <= Math.min(pdf.numPages, maxPages); number += 1) {
    const page = await pdf.getPage(number);
    const { items } = await page.getTextContent();
    for (const item of items) {
      if ("str" in item) text += item.hasEOL ? `${item.str}\n` : item.str;
    }
    text += "\n";
    page.cleanup();
    if (text.length >= maxLength) break;
  }

  parentPort.postMessage({ status: "read", text: text.slice(0, maxLength) });
} catch (error) {
  // Only the kind of the problem: a message could quote the file.
  parentPort.postMessage({
    status: error?.name === "PasswordException" ? "protected" : "damaged",
  });
}
