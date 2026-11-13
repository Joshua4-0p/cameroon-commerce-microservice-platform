const NBSP = " "; // looks like a space, never wraps "12 500" / "FCFA" onto two lines

/** ISO 639-1 code -> language name in the page's language ("fr" -> "Français" / "French"). */
export function languageName(code: string, locale: string): string {
  const name = new Intl.DisplayNames([locale], { type: "language" }).of(code) ?? code;
  return name.charAt(0).toLocaleUpperCase(locale) + name.slice(1);
}

/** Integer XAF -> "12 500 FCFA" (U2: no decimals, space as thousands separator). */
export function formatXaf(amount: number): string {
  if (!Number.isSafeInteger(amount)) throw new RangeError(`XAF amounts are integers, got ${amount}`);
  return `${String(amount).replace(/\B(?=(\d{3})+$)/g, NBSP)}${NBSP}FCFA`;
}
