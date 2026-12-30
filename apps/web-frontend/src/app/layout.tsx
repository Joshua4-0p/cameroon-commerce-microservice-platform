import type { Metadata } from "next";
import { Inter } from "next/font/google";
import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages, getTranslations } from "next-intl/server";
import { ChatDock } from "@/components/chat/chat-dock";
import { SessionProvider } from "@/components/session-provider";
import { shopMessages } from "@/i18n/client-messages";
import { SITE_URL, STORE_NAME } from "@/lib/brand";
import { ogLocale } from "@/lib/seo";
import { getSession } from "@/lib/session";
import "./globals.css";

// §11.3: Inter variable font, latin-ext for French accents.
const inter = Inter({ subsets: ["latin", "latin-ext"], variable: "--font-inter" });

// The locale comes from a cookie (no /fr, /en URL prefix), so every page, <html lang> included, renders per
// request: no static shell. Data can still be cached with "use cache". If static shells become worth it,
// move to a [locale] segment with generateStaticParams and drop this.
// This covers only the root segment: Next 16 still checks every page for client navigations below a shared layout.
// So a page that reads the request (params, the session, per-user data) has a loading.tsx in its own folder, and the
// signed-in layouts ((account), (checkout), admin) say `instant = false` too.
export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const [t, locale] = await Promise.all([getTranslations("meta"), getLocale()]);
  return {
    metadataBase: new URL(SITE_URL),
    title: { default: `${STORE_NAME} – ${t("title")}`, template: `%s · ${STORE_NAME}` },
    description: t("description"),
    // pages that set their own openGraph repeat siteName and locale (Next replaces openGraph, it does not merge it)
    openGraph: { type: "website", siteName: STORE_NAME, locale: ogLocale(locale) },
  };
}

export default async function RootLayout({ children }: LayoutProps<"/">) {
  // The current user is read once per request here and shared with client components via context.
  const [locale, session, messages] = await Promise.all([getLocale(), getSession(), getMessages()]);
  return (
    <html lang={locale} className={inter.variable}>
      <body className="flex min-h-dvh flex-col">
        {/* storefront namespaces only (U1); the admin layout adds every message */}
        <NextIntlClientProvider messages={shopMessages(messages)}>
          <SessionProvider session={session}>
            {children}
            {/* Phase 8: the customer's chat widget, above every route group so it stays open across pages */}
            <ChatDock />
          </SessionProvider>
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
