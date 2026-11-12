import Link from "next/link";
import { getTranslations } from "next-intl/server";

// Focused layout (logo only, no menu), like checkout (§11.5).
export default async function AuthLayout({ children }: LayoutProps<"/">) {
  const t = await getTranslations("common");
  return (
    <div className="flex flex-1 flex-col items-center bg-muted px-4 py-14">
      <Link href="/" className="mb-8 text-xl tracking-tight">
        {t("storeName")}
      </Link>
      <main className="w-full max-w-md">{children}</main>
    </div>
  );
}
