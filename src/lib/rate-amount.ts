/** What an admin types, in the form the server takes: "1 234,5" becomes "1234.5". */
export function normalizeAmountInput(value: string) {
  return value.replace(/\s/g, "").replace(",", ".");
}

/** A rate or a fee: above zero, at most two decimals. Takes the normalized form. */
export function isAmountInput(value: string) {
  return /^\d{1,12}(\.\d{1,2})?$/.test(value) && Number(value) > 0;
}
