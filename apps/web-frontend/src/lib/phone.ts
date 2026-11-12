// U3: the +237 prefix is fixed in the UI; the form holds only the 9 national digits.
// @repo/contracts phoneSchema turns them into E.164 on submit.

/** Keeps digits only, drops a pasted 237/+237 prefix, caps at 9 digits. */
export function phoneDigits(raw: string): string {
  let d = raw.replace(/\D/g, "");
  if (d.length > 9 && d.startsWith("237")) d = d.slice(3);
  return d.slice(0, 9);
}

/** "671234567" -> "6 71 23 45 67" (the way Cameroonian numbers are written). */
export function formatPhone(digits: string): string {
  return [digits.slice(0, 1), digits.slice(1, 3), digits.slice(3, 5), digits.slice(5, 7), digits.slice(7, 9)]
    .filter(Boolean)
    .join(" ");
}
