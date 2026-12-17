import type { DashboardView } from "@repo/contracts";
import { useLocale, useTranslations } from "next-intl";
import { niceTicks } from "@/lib/admin-orders";
import { formatXaf } from "@/lib/format";

const day = (d: string, locale: string, month: "short" | "long" = "short") =>
  new Intl.DateTimeFormat(locale, { day: "numeric", month, timeZone: "UTC" }).format(new Date(`${d}T00:00:00Z`));

/**
 * Revenue per store day (§11.6 "single series in --brand-500, neutral grid"): columns from one baseline, ≤ 24 px
 * wide with a 2 px gap, 4 px rounded tops; hairline grid with clean ticks; a hover tooltip per day (CSS only, no
 * chart library: server-rendered, 0 KB of JS) and the same numbers as a table for keyboards and screen readers.
 */
export function RevenueChart({ days }: { days: DashboardView["days"] }) {
  const t = useTranslations("adminHome");
  const locale = useLocale();
  const ticks = niceTicks(Math.max(0, ...days.map((d) => d.revenueXaf)));
  const top = ticks.at(-1) || 1;
  const compact = new Intl.NumberFormat(locale, { notation: "compact", maximumFractionDigits: 1 }).format;
  const labelled = new Set([0, Math.floor((days.length - 1) / 2), days.length - 1]);

  return (
    <div className="flex flex-col gap-3">
      <div aria-hidden className="grid grid-cols-[auto_1fr] gap-x-2">
        {/* y axis + grid */}
        <div className="relative h-48 w-12 text-right text-xs text-muted-foreground tabular-nums">
          {ticks.map((v) => (
            <span key={v} className="absolute right-0 translate-y-1/2" style={{ bottom: `${(v / top) * 100}%` }}>
              {compact(v)}
            </span>
          ))}
        </div>
        <div className="relative h-48">
          {ticks.map((v) => (
            <div key={v} className="absolute inset-x-0 border-t border-border" style={{ bottom: `${(v / top) * 100}%` }} />
          ))}
          <div className="absolute inset-0 flex items-end gap-0.5">
            {days.map((d, i) => (
              <div key={d.date} className="group relative flex h-full min-w-0 flex-1 items-end justify-center hover:bg-muted/60">
                {d.revenueXaf > 0 && <div className="w-full max-w-6 rounded-t-[4px] bg-brand-500" style={{ height: `${(d.revenueXaf / top) * 100}%` }} />}
                {/* right-hand days open their tooltip leftwards, so it stays inside the card */}
                <div
                  className={`pointer-events-none absolute bottom-full z-10 mb-1 hidden rounded-md ${i > days.length * 0.7 ? "right-0" : i < days.length * 0.3 ? "left-0" : "left-1/2 -translate-x-1/2"} bg-black px-2 py-1 text-xs whitespace-nowrap text-white shadow-lg group-hover:block`}
                >
                  <p className="font-medium">{day(d.date, locale, "long")}</p>
                  <p className="tabular-nums">{formatXaf(d.revenueXaf)}</p>
                  <p>{t("ordersCount", { count: d.orders })}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
        {/* x axis: first, middle and last day */}
        <div />
        <div className="relative mt-1 flex gap-0.5 text-xs text-muted-foreground">
          {days.map((d, i) => (
            <span key={d.date} className="min-w-0 flex-1 overflow-visible text-center whitespace-nowrap">
              {labelled.has(i) ? day(d.date, locale) : ""}
            </span>
          ))}
        </div>
      </div>
      <details>
        <summary className="cursor-pointer underline underline-offset-4 hover:text-brand-700">{t("showTable")}</summary>
        <div className="mt-2 max-h-64 overflow-y-auto">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">{t("chartTitle")}</caption>
            <thead className="text-muted-foreground">
              <tr>
                <th className="py-1 font-medium">{t("day")}</th>
                <th className="py-1 text-right font-medium">{t("revenue")}</th>
                <th className="py-1 text-right font-medium">{t("orders")}</th>
              </tr>
            </thead>
            <tbody>
              {days.map((d) => (
                <tr key={d.date} className="border-t border-border">
                  <td className="py-1">{day(d.date, locale, "long")}</td>
                  <td className="py-1 text-right tabular-nums">{formatXaf(d.revenueXaf)}</td>
                  <td className="py-1 text-right tabular-nums">{d.orders}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}
