import { cookies } from "next/headers";
import { getRequestConfig } from "next-intl/server";

// Locale = cookie, no URL prefix (routes in plan §9 have none). FR is the default.
// Phase 1 sets this cookie from the switcher and from the signed-in user's stored locale.
export const locales = ["fr", "en"] as const;
export type Locale = (typeof locales)[number];
export const LOCALE_COOKIE = "NEXT_LOCALE";

const isLocale = (v: string | undefined): v is Locale => locales.includes(v as Locale);

export default getRequestConfig(async () => {
  const fromCookie = (await cookies()).get(LOCALE_COOKIE)?.value;
  const locale: Locale = isLocale(fromCookie) ? fromCookie : "fr";
  return { locale, messages: (await import(`../../messages/${locale}.json`)).default };
});
