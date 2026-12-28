import { getTranslations } from "next-intl/server";

/** Account pages read the signed-in user's data per request: a title and cards while it loads. */
export default async function AccountLoading() {
  const t = await getTranslations("common");
  return (
    <div role="status" aria-label={t("loading")} className="flex max-w-2xl animate-pulse flex-col gap-8">
      <div className="h-10 w-56 rounded bg-neutral-50" />
      <div className="h-40 rounded-xl bg-neutral-50" />
      <div className="h-24 rounded-xl bg-neutral-50" />
    </div>
  );
}
