import type { Metadata } from "next";
import { Inter } from "next/font/google";
import { NextIntlClientProvider } from "next-intl";
import { getLocale, getTranslations } from "next-intl/server";
import { Providers } from "@/components/providers";
import "./globals.css";

// §11.3: Inter variable font, latin-ext for French accents.
const inter = Inter({ subsets: ["latin", "latin-ext"], variable: "--font-inter" });

// The locale comes from a cookie (no /fr, /en URL prefix), so every page, <html lang> included, renders per
// request: no static shell. Data can still be cached with "use cache". If static shells become worth it,
// move to a [locale] segment with generateStaticParams and drop this.
export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("meta");
  return { title: t("title"), description: t("description") };
}

export default async function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang={await getLocale()} className={inter.variable}>
      <body className="flex min-h-dvh flex-col">
        <NextIntlClientProvider>
          <Providers>{children}</Providers>
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
