import Link from "next/link";
import { getTranslations } from "next-intl/server";

// Placeholder shop chrome (§11.4): announcement bar, header, black footer. Filled in from Phase 2.
export default async function ShopLayout({ children }: LayoutProps<"/">) {
  const t = await getTranslations();
  return (
    <>
      <div className="bg-black py-2 text-center text-[13px] text-white">{t("shop.help")}</div>
      <header className="border-b border-border">
        <div className="mx-auto flex h-16 max-w-[1440px] items-center px-4 md:px-8">
          <Link href="/" className="text-xl tracking-tight">
            {t("common.storeName")}
          </Link>
        </div>
      </header>
      <main className="mx-auto w-full max-w-[1440px] flex-1 px-4 py-14 md:px-8 md:py-24">{children}</main>
      <footer className="bg-black px-4 py-10 text-sm text-white md:px-8">{t("common.storeName")}</footer>
    </>
  );
}
