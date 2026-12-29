"use client";

import { useTranslations } from "next-intl";
import { RowsPlaceholder } from "@/components/rows-placeholder";
import { useSession } from "@/components/session-provider";
import { Button } from "@/components/ui/button";

/**
 * Shown by protected layouts while SessionProvider refreshes an expired access token. If that refresh fails without
 * signing out (the service is down or slow), what failed and a Retry button: never an endless placeholder (§11.5).
 */
export function SessionPending() {
  const { refreshFailed, retryRefresh } = useSession();
  const t = useTranslations("common");
  const te = useTranslations("errors");
  if (!refreshFailed) return <RowsPlaceholder label={t("loading")} rows={4} className="w-full max-w-2xl flex-1 self-center p-14" />;
  return (
    <div role="alert" className="flex flex-1 flex-col items-center justify-center gap-4 p-14 text-center">
      <p>{te("pageFailed")}</p>
      <Button variant="secondary" size="sm" onClick={retryRefresh}>
        {te("retry")}
      </Button>
    </div>
  );
}
