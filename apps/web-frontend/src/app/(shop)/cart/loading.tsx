import { getTranslations } from "next-intl/server";

/** Cart shape (lines left, summary right) while the delivery estimate is read for the page. */
export default async function CartLoading() {
  const t = await getTranslations("common");
  return (
    <div role="status" aria-label={t("loading")} className="flex animate-pulse flex-col gap-8">
      <div className="h-10 w-40 rounded bg-neutral-50" />
      <div className="grid items-start gap-8 lg:grid-cols-[1fr_400px] lg:gap-12">
        <div className="flex flex-col gap-4">
          <div className="h-28 rounded-xl bg-neutral-50" />
          <div className="h-28 rounded-xl bg-neutral-50" />
        </div>
        <div className="h-64 rounded-3xl bg-neutral-50" />
      </div>
    </div>
  );
}
