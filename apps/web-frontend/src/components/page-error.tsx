"use client";

import { useTranslations } from "next-intl";

/**
 * error.tsx of the signed-in sections and the root: the page (or the session check) failed or timed out.
 * `retry` re-renders the segment on the server (Next 16), unlike `reset`.
 * A plain <button> styled as Button's "secondary": every route loads this boundary, and Button brings Slot + cva (U1).
 */
export function PageError({ retry }: { error: Error; retry: () => void }) {
  const t = useTranslations("shopError");
  const te = useTranslations("errors");
  return (
    <section role="alert" className="flex flex-1 flex-col items-center justify-center gap-4 px-4 py-16 text-center">
      <h1 className="text-[28px] md:text-[40px]">{t("title")}</h1>
      <p className="max-w-md text-muted-foreground">{te("pageFailed")}</p>
      <button
        type="button"
        onClick={retry}
        className="inline-flex h-11 items-center justify-center rounded-full bg-secondary px-6 text-sm font-medium text-secondary-foreground outline-none transition-colors duration-200 hover:bg-secondary/85 focus-visible:ring-[3px] focus-visible:ring-ring"
      >
        {te("retry")}
      </button>
    </section>
  );
}
