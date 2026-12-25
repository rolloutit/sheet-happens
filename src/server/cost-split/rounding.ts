/** Forints have no fillér on an invoice or a payslip; every other currency is divided to the cent. */
export function roundMoney(cents: number, currencyCode: string) {
  const unit = currencyCode === "HUF" ? 100 : 1;
  return Math.round(cents / unit) * unit;
}
