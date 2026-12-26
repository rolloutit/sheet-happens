import { createHash } from "node:crypto";

import { checkInvoiceIdentity, type InvoiceParty } from "@/src/server/invoices/invoice-checks";
import { NEXT_READING } from "@/src/server/invoices/invoice-text";
import { extractPdfText } from "@/src/server/search/files/extract";
import { isOcrAvailable, tesseract, type PictureText } from "@/src/server/search/files/ocr";

import type { QuickDeps, QuickFileText } from "./client";
import { fetchQuickFile } from "./files";

/** Whether the file of an item in QUiCK is one of our invoices. */

export type InvoiceIdentity = {
  /** Of our own file. */
  sha256: string;
  invoiceNumber: string;
  /** Net, like `400000.00`. */
  amount: string;
  currencyCode: string;
  buyer: InvoiceParty;
  seller: InvoiceParty;
};
/** `unclear`: a person has to look at it. */
export type InvoiceVerdict = "same" | "other" | "unclear";

/** An invoice has one or two pages; reading a picture of one takes seconds. */
const MAX_SCANNED_PAGES = 3;

type FileReading = QuickFileText & { sha256: string | null };
/**
 * The last files read, so that the next attempt goes on where this one stopped. The file of an item
 * cannot be replaced in QUiCK. Kept in memory only.
 */
const readings = new Map<number, FileReading>();
const MAX_READINGS = 50;

export const sha256Of = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

export async function compareFile(
  expenseId: number,
  invoice: InvoiceIdentity,
  { hasOtherAmount, deps }: { hasOtherAmount: boolean; deps: QuickDeps },
): Promise<InvoiceVerdict> {
  const file = readings.get(expenseId) ?? (await readFile(expenseId, deps));
  // Without a file only what was typed in can tell.
  if (!file) return hasOtherAmount ? "other" : "unclear";
  if (file.sha256 === invoice.sha256) return "same";
  return judgeText(file, invoice, { hasOtherAmount });
}

/**
 * `same` needs the number, the amount and the issuer: a number alone can be a date or a part of an
 * address. `other` needs a sign that the text was read well, because a poor scan holds nothing of ours
 * either: our own company on it, or an amount in QUiCK that is not this one's. That amount says nothing
 * about a picture, which QUiCK may have misread as well.
 */
export function judgeText(
  { text, isWhole, isPicture = false }: QuickFileText,
  invoice: Omit<InvoiceIdentity, "sha256">,
  { hasOtherAmount }: { hasOtherAmount: boolean },
): InvoiceVerdict {
  if (!text.trim()) return "unclear";
  const { invoiceNumber, amount, seller, buyer } = checkInvoiceIdentity(text, invoice);
  const isThere = (party: typeof seller) => party.name === "found" || party.taxNumber === "found";
  const hasNumber = invoiceNumber === "found";
  if (hasNumber && amount === "found" && isThere(seller)) return "same";

  const isIssuerKnown = seller.name !== "unknown" || seller.taxNumber !== "unknown";
  const isReadWell = isWhole && (isThere(buyer) || (hasOtherAmount && !isPicture));
  return isReadWell && isIssuerKnown && !hasNumber && !isThere(seller) ? "other" : "unclear";
}

async function readFile(expenseId: number, deps: QuickDeps): Promise<FileReading | null> {
  const bytes = await fetchQuickFile(expenseId, deps);
  // It may still get one.
  if (!bytes) return null;
  const reading: FileReading =
    bytes === "too_large"
      ? { sha256: null, text: "", isWhole: false }
      : { sha256: sha256Of(bytes), ...(await readInvoiceText(bytes, deps)) };
  readings.set(expenseId, reading);
  if (readings.size > MAX_READINGS) readings.delete(readings.keys().next().value!);
  return reading;
}

export const readInvoiceText = (bytes: Uint8Array, deps: QuickDeps) =>
  (deps.readFile ?? readText)(bytes);

/** The text of a PDF or a photo, with what stands in pictures. */
async function readText(bytes: Uint8Array): Promise<QuickFileText> {
  const isPdf = Buffer.from(bytes.subarray(0, 1024)).includes("%PDF-");
  if (!isPdf) {
    if (!(await isOcrAvailable())) return { text: "", isWhole: false };
    return ofPictures("", [await tesseract.readPhoto(bytes)]);
  }

  const extracted = await extractPdfText(bytes);
  if (extracted.status !== "read") return { text: "", isWhole: false };
  const { text, scannedPages } = extracted;
  if (scannedPages.length === 0) return { text, isWhole: true };
  if (!(await isOcrAvailable())) return { text, isWhole: false };

  const pages = scannedPages.slice(0, MAX_SCANNED_PAGES);
  const seen: PictureText[] = [];
  // Each finds what the other one loses.
  for (const layout of ["form", "any"] as const) {
    seen.push(await tesseract.readPages(bytes, pages, { layout, markUnsure: true }));
  }
  const all = ofPictures(text, seen);
  return { ...all, isWhole: all.isWhole && pages.length === scannedPages.length };
}

function ofPictures(text: string, seen: readonly PictureText[]): QuickFileText {
  const read = seen.filter((picture) => picture !== "too_large");
  return {
    text: [text, ...read.map((picture) => picture.text)].join(NEXT_READING),
    isPicture: true,
    isWhole: read.length === seen.length && read.every(({ failed }) => !failed),
  };
}
