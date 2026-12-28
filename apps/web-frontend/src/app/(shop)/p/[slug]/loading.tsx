import { getTranslations } from "next-intl/server";

/**
 * §11.5 product page shape (gallery left, details right) while the book loads. Its own boundary so a click from one
 * book to another (the rows below the book) shows this at once: the shop's boundary sits above /p and does not cover it.
 */
export default async function ProductLoading() {
  const t = await getTranslations("common");
  return (
    <div role="status" aria-label={t("loading")} className="grid animate-pulse gap-10 lg:grid-cols-2 lg:gap-16">
      <div className="aspect-[3/4] rounded-xl bg-neutral-50" />
      <div className="flex flex-col gap-6">
        <div className="h-3 w-1/3 rounded bg-neutral-50" />
        <div className="h-10 w-3/4 rounded bg-neutral-50" />
        <div className="h-7 w-1/4 rounded bg-neutral-50" />
        <div className="h-24 rounded-xl bg-neutral-50" />
        <div className="h-12 rounded-full bg-neutral-50" />
        <div className="h-40 rounded-xl bg-neutral-50" />
      </div>
    </div>
  );
}
