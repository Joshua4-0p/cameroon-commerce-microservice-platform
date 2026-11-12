const NBSP = " "; // looks like a space, never wraps "12 500" / "FCFA" onto two lines

/** Integer XAF -> "12 500 FCFA" (U2: no decimals, space as thousands separator). */
export function formatXaf(amount: number): string {
  if (!Number.isSafeInteger(amount)) throw new RangeError(`XAF amounts are integers, got ${amount}`);
  return `${String(amount).replace(/\B(?=(\d{3})+$)/g, NBSP)}${NBSP}FCFA`;
}
