"use client";

import type { ShippingQuoteInput, ShippingQuoteResponse } from "@repo/contracts";
import { Truck } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { ApiRequestError } from "@/lib/api";
import { formatXaf } from "@/lib/format";
import { etaText, fetchQuote, locName, quoteTrigger } from "@/lib/locations";

export type QuoteState =
  | { status: "idle" | "loading" | "noRate" | "error" }
  | { status: "ok"; quote: ShippingQuoteResponse };

/** Live shipping quote (U4, F08) for what is chosen so far, debounced; null input = nothing to quote yet. */
export function useShippingQuote(input: ShippingQuoteInput | null): QuoteState {
  const key = input ? JSON.stringify(input) : "";
  const [result, setResult] = useState<{ key: string; state: QuoteState }>({ key: "", state: { status: "idle" } });
  const [trigger] = useState(() =>
    quoteTrigger((k, isCurrent) => {
      const keep = (state: QuoteState) => isCurrent() && setResult({ key: k, state });
      fetchQuote(JSON.parse(k) as ShippingQuoteInput).then(
        (quote) => keep({ status: "ok", quote }),
        (e: unknown) => keep({ status: e instanceof ApiRequestError && e.status === 409 ? "noRate" : "error" }),
      );
    }),
  );
  useEffect(() => trigger.push(key), [key, trigger]);
  useEffect(() => trigger.cancel, [trigger]);
  if (!key) return { status: "idle" };
  return result.key === key ? result.state : { status: "loading" };
}

/**
 * "Livraison à Bonamoussadi : 1 000 FCFA, 1–2 jours" + which rate applied, in plain words. `exact` = a city is
 * chosen; before that the fee is only an estimate.
 */
export function QuoteLine({ state, place, exact }: { state: QuoteState; place: string; exact: boolean }) {
  const t = useTranslations("shipping");
  const locale = useLocale();
  if (state.status === "idle") return <div role="status" aria-live="polite" />;
  return (
    <div role="status" aria-live="polite" className="flex items-start gap-3 rounded-xl bg-muted px-4 py-3 text-sm [&_svg]:size-5">
      <Truck aria-hidden strokeWidth={1.5} className="mt-0.5 shrink-0" />
      <div>
        {state.status === "loading" && <p className="text-muted-foreground">{t("quoteLoading")}</p>}
        {state.status === "noRate" && <p className="text-danger">{t("noRate")}</p>}
        {state.status === "error" && <p className="text-danger">{t("quoteError")}</p>}
        {state.status === "ok" && (
          <>
            <p className="font-medium">
              {t(exact ? "quoteTo" : "quoteEstimate", {
                place,
                fee: formatXaf(state.quote.feeXaf),
                eta: etaText(t, state.quote.etaMinDays, state.quote.etaMaxDays),
              })}
            </p>
            <p className="text-muted-foreground">
              {t("matched", { level: state.quote.matched.level, name: locName(state.quote.matched, locale) })}
              {!exact && ` ${t("pickCity")}`}
            </p>
          </>
        )}
      </div>
    </div>
  );
}
