import { getTranslations } from "next-intl/server";

/**
 * §11.6 page shape (title, description, one card) while an admin page reads its data. Every admin page folder
 * re-exports this: a page's own boundary is what makes a click between admin pages show it at once.
 */
export default async function AdminLoading() {
  const t = await getTranslations("common");
  return (
    <div role="status" aria-label={t("loading")} className="animate-pulse">
      <div className="mb-6 flex flex-col gap-2">
        <div className="h-8 w-48 rounded bg-neutral-50" />
        <div className="h-4 w-80 max-w-full rounded bg-neutral-50" />
      </div>
      <div className="h-80 rounded-xl bg-neutral-50" />
    </div>
  );
}
