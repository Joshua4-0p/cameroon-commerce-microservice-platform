import { getTranslations } from "next-intl/server";

// Placeholder admin shell (§11.6): white 240 px sidebar, top bar, white cards on a neutral-50 page, 14 px base text.
export default async function AdminLayout({ children }: LayoutProps<"/admin">) {
  const t = await getTranslations();
  return (
    <div className="flex flex-1 bg-muted text-sm">
      <nav aria-label={t("admin.nav")} className="hidden w-60 shrink-0 border-r border-border bg-background p-4 md:block">
        <p className="text-base">{t("common.storeName")}</p>
      </nav>
      <div className="flex flex-1 flex-col">
        <header className="h-14 border-b border-border bg-background" />
        <main className="flex-1 p-4 md:p-8">{children}</main>
      </div>
    </div>
  );
}
