import Link from "next/link";
import { getTranslations } from "next-intl/server";

// Placeholder account shell; account navigation arrives with the account pages (Phase 1+).
export default async function AccountLayout({ children }: LayoutProps<"/">) {
  const t = await getTranslations("common");
  return (
    <>
      <header className="border-b border-border">
        <div className="mx-auto flex h-16 max-w-[1440px] items-center px-4 md:px-8">
          <Link href="/" className="text-xl tracking-tight">
            {t("storeName")}
          </Link>
        </div>
      </header>
      <main className="mx-auto w-full max-w-[1440px] flex-1 px-4 py-14 md:px-8">{children}</main>
    </>
  );
}
