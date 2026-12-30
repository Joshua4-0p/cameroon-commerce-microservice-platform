"use client";

import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";

/**
 * The catalogue could not be loaded (gateway down, timeout): say so and offer a retry.
 * `retry` re-fetches the segment from the server; `reset` would only re-render the failed payload.
 */
export default function ShopError({ retry }: { error: Error; retry: () => void }) {
  const t = useTranslations("shopError");
  return (
    <section role="alert" className="flex flex-col items-center gap-4 py-16 text-center md:py-24">
      <h1 className="text-[28px] md:text-[40px]">{t("title")}</h1>
      <p className="max-w-md text-muted-foreground">{t("text")}</p>
      <Button variant="secondary" onClick={retry}>
        {t("retry")}
      </Button>
    </section>
  );
}
