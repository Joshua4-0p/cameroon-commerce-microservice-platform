"use client";

import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";

/** The catalogue could not be loaded (gateway down, timeout): say so and offer a retry. */
export default function ShopError({ reset }: { error: Error; reset: () => void }) {
  const t = useTranslations("shopError");
  return (
    <section role="alert" className="flex flex-col items-center gap-4 py-16 text-center md:py-24">
      <h1 className="text-[28px] md:text-[40px]">{t("title")}</h1>
      <p className="max-w-md text-muted-foreground">{t("text")}</p>
      <Button variant="secondary" onClick={reset}>
        {t("retry")}
      </Button>
    </section>
  );
}
