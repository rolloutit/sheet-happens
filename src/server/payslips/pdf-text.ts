import { getDocumentProxy } from "unpdf";

/** One run of text as the PDF draws it. `x`/`y` are the baseline origin in PDF user space. */
export type PdfTextItem = { str: string; x: number; y: number; width: number };

type PdfDocument = Awaited<ReturnType<typeof getDocumentProxy>>;

/**
 * The text items of page 1 with their positions. Thin on purpose: no network, no OCR, no model.
 * The order of the items follows the PDF content stream, which is not reading order, so callers
 * work from the coordinates.
 */
export async function extractPdfTextItems(bytes: Uint8Array): Promise<PdfTextItem[]> {
  return readPageItems(await openPdf(bytes), 1);
}

/** The same for a PDF of many pages, which can also be cut into smaller ones. */
export async function openPdfPages(bytes: Uint8Array) {
  const pdf = await openPdf(bytes);
  return {
    pageCount: pdf.numPages,
    /** Pages count from 1. */
    readPage: (page: number) => readPageItems(pdf, page),
    /**
     * A new PDF of only these pages. pdf.js writes it from what the pages refer to, so nothing of the
     * pages left out is in the file, not even hidden.
     */
    cut: (pages: readonly number[]): Promise<Uint8Array> =>
      pdf.extractPages([{ document: null, includePages: pages.map((page) => page - 1) }]),
    close: () => pdf.loadingTask.destroy(),
  };
}

function openPdf(bytes: Uint8Array) {
  // unpdf transfers the buffer to its worker; hand it a copy so the caller's bytes stay usable.
  return getDocumentProxy(new Uint8Array(bytes));
}

async function readPageItems(pdf: PdfDocument, pageNumber: number): Promise<PdfTextItem[]> {
  const page = await pdf.getPage(pageNumber);
  const content = await page.getTextContent();
  const items: PdfTextItem[] = [];
  for (const item of content.items) {
    if (!("str" in item) || !Array.isArray(item.transform)) continue;
    items.push({
      str: item.str,
      x: item.transform[4] as number,
      y: item.transform[5] as number,
      width: item.width,
    });
  }
  return items;
}
