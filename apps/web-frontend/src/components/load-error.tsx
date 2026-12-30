"use client";

import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { errorKey } from "@/lib/api";
import { cn } from "@/lib/utils";

/** Runs onRetry, then refetches every failed query shown on the page (active); cancelRefetch false: the one onRetry just started is not fetched twice. */
export function retryFailed(qc: QueryClient, onRetry: () => unknown) {
  void onRetry();
  return qc.refetchQueries({ type: "active", predicate: (q) => q.state.status === "error" }, { cancelRefetch: false });
}

/**
 * A list or detail that failed to load (or timed out): what happened in one sentence and a Retry button, never an
 * endless spinner. `onRetry` is usually the query's `refetch`. Retry also refetches every other query on the page that
 * failed (the categories and tab counts beside a list), so the page recovers whole, not with "—" in every row.
 */
export function LoadError({ error, onRetry, className }: { error: unknown; onRetry: () => unknown; className?: string }) {
  const te = useTranslations("errors");
  const qc = useQueryClient();
  return (
    <div role="alert" className={cn("flex flex-col items-center gap-4 px-6 py-12 text-center", className)}>
      <p>
        {te("loadFailed")} {te(errorKey(error))}
      </p>
      <Button variant="secondary" size="sm" onClick={() => retryFailed(qc, onRetry)}>
        {te("retry")}
      </Button>
    </div>
  );
}
