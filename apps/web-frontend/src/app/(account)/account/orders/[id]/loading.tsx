import { getTranslations } from "next-intl/server";

/**
 * W6: shown at once while the order is read (right after Pay the checkout navigates here), instead of keeping the
 * checkout's "opening your order" line until the whole page has rendered.
 */
export default async function OrderLoading() {
  const t = await getTranslations("common");
  return (
    <div role="status" aria-label={t("loading")} className="flex max-w-5xl animate-pulse flex-col gap-8">
      <div className="flex flex-col gap-4">
        <div className="h-4 w-32 rounded bg-neutral-50" />
        <div className="h-10 w-72 rounded bg-neutral-50" />
      </div>
      <div className="h-64 rounded-xl bg-neutral-50" />
      <div className="grid gap-6 lg:grid-cols-[1fr_360px]">
        <div className="h-48 rounded-xl bg-neutral-50" />
        <div className="h-48 rounded-xl bg-neutral-50" />
      </div>
    </div>
  );
}
