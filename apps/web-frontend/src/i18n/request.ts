import { type Locale, LOCALES } from "@repo/contracts";
import { cookies } from "next/headers";
import { getRequestConfig } from "next-intl/server";
import { LOCALE_COOKIE } from "@/lib/locale";
import en from "../../messages/en.json";
import fr from "../../messages/fr.json";

// Locale = cookie, no URL prefix (routes in plan §9 have none). FR is the default.
// The cookie is set by the FR/EN switcher and, at sign-in, from the user's stored locale.
const isLocale = (v: string | undefined): v is Locale => LOCALES.includes(v as Locale);

// Both files imported statically (server only, small): no template-literal import() whose bundler context could
// serve a stale copy of one locale's file in dev.
const MESSAGES: Record<Locale, typeof en> = { en, fr };

export default getRequestConfig(async () => {
  const fromCookie = (await cookies()).get(LOCALE_COOKIE)?.value;
  const locale: Locale = isLocale(fromCookie) ? fromCookie : "fr";
  return { locale, messages: MESSAGES[locale] };
});
