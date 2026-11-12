import { getTranslations } from "next-intl/server";

/** Shown by protected layouts while SessionProvider refreshes an expired access token. */
export async function SessionPending() {
  const t = await getTranslations("common");
  return (
    <p role="status" className="flex flex-1 items-center justify-center p-14 text-muted-foreground">
      {t("loading")}
    </p>
  );
}
