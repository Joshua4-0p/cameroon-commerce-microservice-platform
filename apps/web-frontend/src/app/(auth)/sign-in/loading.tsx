import { getTranslations } from "next-intl/server";

/** The auth card's shape while the page checks the session (signed-in visitors are sent on). */
export default async function AuthLoading() {
  const t = await getTranslations("common");
  return (
    <div role="status" aria-label={t("loading")} className="flex animate-pulse flex-col gap-6 rounded-lg border border-border bg-card p-6 md:p-8">
      <div className="h-8 w-2/3 rounded bg-neutral-50" />
      <div className="h-11 rounded-lg bg-neutral-50" />
      <div className="h-11 rounded-lg bg-neutral-50" />
      <div className="h-11 rounded-full bg-neutral-50" />
    </div>
  );
}
