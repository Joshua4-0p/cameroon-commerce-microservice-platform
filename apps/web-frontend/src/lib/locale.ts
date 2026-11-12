import type { Locale } from "@repo/contracts";

// Same cookie name next-intl reads in src/i18n/request.ts. One year; not httpOnly (the switcher sets it).
export const LOCALE_COOKIE = "NEXT_LOCALE";

export function setLocaleCookie(locale: Locale) {
  document.cookie = `${LOCALE_COOKIE}=${locale}; path=/; max-age=31536000; samesite=lax`;
}
