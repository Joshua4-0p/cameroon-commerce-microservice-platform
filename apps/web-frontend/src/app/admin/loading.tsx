import { getTranslations } from "next-intl/server";

/**
 * §11.6 page shape (title, description, one card) while an admin page reads its data. Every admin page folder
 * re-exports this: a page's own boundary is what makes a click between admin pages show it at once.
 * The admin page is --neutral-50, so the title bars are --neutral-200 and the card is white with grey rows (§11.5).
 */
export default async function AdminLoading() {
  const t = await getTranslations("common");
  return (
    <div role="status" aria-label={t("loading")} className="animate-pulse">
      <div className="mb-6 flex flex-col gap-2">
        <div className="h-8 w-48 rounded bg-neutral-200" />
        <div className="h-4 w-80 max-w-full rounded bg-neutral-200" />
      </div>
      <div className="flex flex-col gap-2 rounded-lg border border-border bg-card p-4">
        {Array.from({ length: 6 }, (_, i) => (
          <div key={i} className="h-12 rounded-md bg-neutral-50" />
        ))}
      </div>
    </div>
  );
}
