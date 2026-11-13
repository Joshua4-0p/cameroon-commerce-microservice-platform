import { getTranslations } from "next-intl/server";

/** Streaming fallback for shop pages: a banner and a grid of cover tiles while the catalogue loads. */
export default async function ShopLoading() {
  const t = await getTranslations("common");
  return (
    <div role="status" aria-label={t("loading")} className="animate-pulse">
      <div className="mb-10 h-36 rounded-xl bg-neutral-50" />
      <ul className="grid grid-cols-2 gap-x-4 gap-y-10 md:grid-cols-3 md:gap-x-6 xl:grid-cols-4">
        {Array.from({ length: 8 }, (_, i) => (
          <li key={i} className="flex flex-col gap-3">
            <div className="aspect-[3/4] rounded-lg bg-neutral-50" />
            <div className="h-3 w-1/2 rounded bg-neutral-50" />
            <div className="h-4 w-3/4 rounded bg-neutral-50" />
          </li>
        ))}
      </ul>
    </div>
  );
}
