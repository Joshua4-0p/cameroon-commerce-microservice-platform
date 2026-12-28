"use client";

import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";

/**
 * error.tsx of the signed-in sections and the root: the page (or the session check) failed or timed out.
 * `retry` re-renders the segment on the server (Next 16), unlike `reset`.
 */
export function PageError({ retry }: { error: Error; retry: () => void }) {
  const t = useTranslations("shopError");
  const te = useTranslations("errors");
  return (
    <section role="alert" className="flex flex-1 flex-col items-center justify-center gap-4 px-4 py-16 text-center">
      <h1 className="text-[28px] md:text-[40px]">{t("title")}</h1>
      <p className="max-w-md text-muted-foreground">{te("pageFailed")}</p>
      <Button variant="secondary" onClick={retry}>
        {te("retry")}
      </Button>
    </section>
  );
}
