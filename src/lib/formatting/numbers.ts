/** `1 234` — entry and people counts. Integers only, so fraction digits are pinned off. */
export function formatCount(value: number, locale: string) {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(value);
}

/** `50%` — a ratio (0.5) as a percentage, whole unless decimals are asked for. */
export function formatPercent(ratio: number, locale: string, maximumFractionDigits = 0) {
  return new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits }).format(ratio);
}
