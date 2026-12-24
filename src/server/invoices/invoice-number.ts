/** One spelling for the dashes and spaces a PDF or a keyboard can produce. */
export function normalizeTypography(text: string) {
  return text
    .replace(/[\u2010-\u2015\u2212\u00ad]/g, "-")
    .replace(/[\u00a0\u2000-\u200a\u202f]/g, " ");
}

/**
 * What two invoice numbers are compared by. Only case, spaces and the kind of dash are ignored:
 * without its other signs, `2026/1-11` would be the same number as `2026/11-1`.
 */
export function invoiceNumberKey(invoiceNumber: string) {
  return normalizeTypography(invoiceNumber).replace(/\s+/g, "").toUpperCase();
}
