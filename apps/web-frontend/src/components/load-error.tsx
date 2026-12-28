"use client";

import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { errorKey } from "@/lib/api";
import { cn } from "@/lib/utils";

/**
 * A list or detail that failed to load (or timed out): what happened in one sentence and a Retry button, never an
 * endless spinner. `onRetry` is usually the query's `refetch`.
 */
export function LoadError({ error, onRetry, className }: { error: unknown; onRetry: () => unknown; className?: string }) {
  const te = useTranslations("errors");
  return (
    <div role="alert" className={cn("flex flex-col items-center gap-4 px-6 py-12 text-center", className)}>
      <p>
        {te("loadFailed")} {te(errorKey(error))}
      </p>
      <Button variant="secondary" size="sm" onClick={() => void onRetry()}>
        {te("retry")}
      </Button>
    </div>
  );
}
