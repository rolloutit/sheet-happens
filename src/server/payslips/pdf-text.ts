import { getDocumentProxy } from "unpdf";

/** One run of text as the PDF draws it. `x`/`y` are the baseline origin in PDF user space. */
export type PdfTextItem = { str: string; x: number; y: number; width: number };

/**
 * The text items of page 1 with their positions. Thin on purpose: no network, no OCR, no model.
 * The order of the items follows the PDF content stream, which is not reading order, so callers
 * work from the coordinates.
 */
export async function extractPdfTextItems(bytes: Uint8Array): Promise<PdfTextItem[]> {
  // unpdf transfers the buffer to its worker; hand it a copy so the caller's bytes stay usable.
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  const page = await pdf.getPage(1);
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
