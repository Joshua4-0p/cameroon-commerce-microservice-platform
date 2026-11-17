"use client";

import type { LocationNode, ShippingQuoteResponse } from "@repo/contracts";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { Field, fieldAria } from "@/components/form-field";
import { QuoteLine, useShippingQuote } from "@/components/shipping-quote";
import { Input } from "@/components/ui/input";
import { byDisplayName, childrenQuery, type LocationValue, loadLocations, locName, pickLocation, quoteInput, REGIONS, setQuarter } from "@/lib/locations";

const control =
  "h-11 w-full rounded-md border border-input bg-background px-3 text-base outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/40 disabled:opacity-60 aria-invalid:border-destructive";

/** One location list, loaded when its parent is chosen (null = no parent yet); lists are cached per tab in lib/locations. */
function useLocations(query: string | null) {
  const [state, setState] = useState<{ query: string; items?: LocationNode[]; failed?: boolean }>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (query === null) return;
    let live = true;
    loadLocations(query).then(
      (items) => live && setState({ query, items }),
      () => live && setState({ query, failed: true }),
    );
    return () => {
      live = false;
    };
  }, [query, attempt]);
  const current = query !== null && state?.query === query ? state : undefined;
  return {
    items: current?.items,
    loading: query !== null && !current,
    failed: !!current?.failed,
    retry: () => {
      setState(undefined);
      setAttempt((a) => a + 1);
    },
  };
}
type List = ReturnType<typeof useLocations>;

/**
 * Region → Division → Sub-division (optional) → City → Quarter (pick from the list or type it), with the live
 * shipping quote under it (G10, U4, F08). Controlled: `value` / `onChange`. Every list is short (≤ 18 entries, the
 * tree is cascaded), so the selects are native: type-ahead, keyboard and the phone's own picker. `compact` (product
 * page) hides the sub-division and makes the quarter optional.
 */
export function LocationPicker({
  value,
  onChange,
  invalid = [],
  idPrefix,
  compact,
  onQuote,
  messages,
}: {
  value: LocationValue;
  onChange: (v: LocationValue) => void;
  /** Fields to show as wrong (`regionId`, `divisionId`, `cityId`, `quarterText`). */
  invalid?: readonly string[];
  idPrefix: string;
  compact?: boolean;
  /** A more precise text for a flagged field (otherwise `addressForm.errors.<field>`). */
  messages?: Partial<Record<string, string>>;
  /** The current quote, or null while there is none (loading, error, nothing chosen). */
  onQuote?: (quote: ShippingQuoteResponse | null) => void;
}) {
  const t = useTranslations("addressForm");
  const locale = useLocale();
  const order = byDisplayName(locale);
  const regions = useLocations(REGIONS);
  const divisions = useLocations(value.regionId ? childrenQuery(value.regionId) : null);
  // A division's children are its sub-divisions plus the cities spanning several of them (Douala, Yaoundé).
  const divisionKids = useLocations(value.divisionId && !compact ? childrenQuery(value.divisionId) : null);
  const allCities = useLocations(value.divisionId ? childrenQuery(value.divisionId, "CITY") : null);
  const quarters = useLocations(value.cityId ? childrenQuery(value.cityId) : null);

  const subdivisions = divisionKids.items?.filter((n) => n.level === "SUBDIVISION");
  const fits = (c: LocationNode, sub: string) => !sub || c.parentId === sub || c.parentId === value.divisionId;
  const cities = allCities.items?.filter((c) => fits(c, value.subdivisionId));
  const quarterItems = (quarters.items ?? []).filter((q) => q.level === "QUARTER").sort(order);
  const find = (list: List, id: string) => (id ? list.items?.find((n) => n.id === id) : undefined);
  const city = find(allCities, value.cityId);
  const chosen = city ?? find(divisions, value.divisionId) ?? find(regions, value.regionId);
  const place = value.quarterText.trim() || (chosen ? locName(chosen, locale) : "");

  const quote = useShippingQuote(quoteInput(value));
  const okQuote = quote.status === "ok" ? quote.quote : null;
  useEffect(() => onQuote?.(okQuote), [okQuote, onQuote]);

  const select = (field: "regionId" | "divisionId" | "subdivisionId" | "cityId", label: string, list: List, options: LocationNode[] | undefined, onPick: (n: LocationNode | null) => void) => {
    const id = `${idPrefix}-${field}`;
    const error = invalid.includes(field) ? (messages?.[field] ?? t(`errors.${field}`)) : list.failed ? t("listError") : undefined;
    return (
      <Field id={id} label={label} error={error}>
        <select
          {...fieldAria(id, error)}
          value={value[field]}
          disabled={!options}
          onChange={(e) => onPick(options?.find((o) => o.id === e.target.value) ?? null)}
          className={control}
        >
          <option value="">{list.loading ? t("loading") : t("choose")}</option>
          {options
            ?.slice()
            .sort(order)
            .map((o) => (
              <option key={o.id} value={o.id}>
                {locName(o, locale)}
              </option>
            ))}
        </select>
        {list.failed && (
          <button type="button" onClick={list.retry} className="self-start text-sm underline underline-offset-4 outline-none hover:text-brand-700 focus-visible:ring-[3px] focus-visible:ring-ring">
            {t("retry")}
          </button>
        )}
      </Field>
    );
  };

  const qid = `${idPrefix}-quarterText`;
  const quarterError = invalid.includes("quarterText") ? (messages?.quarterText ?? t("errors.quarterText")) : undefined;
  const quarterHelp = value.cityId ? t(quarterItems.length ? "quarterHelpList" : "quarterHelpType") : undefined;

  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
      {select("regionId", t("region"), regions, regions.items, (n) => onChange(pickLocation(value, "region", n)))}
      {select("divisionId", t("division"), divisions, divisions.items, (n) => onChange(pickLocation(value, "division", n)))}
      {!compact &&
        subdivisions?.length !== 0 &&
        select("subdivisionId", t("optional", { label: t("subdivision") }), divisionKids, subdivisions, (n) =>
          onChange(pickLocation(value, "subdivision", n, { keepCity: !!city && fits(city, n?.id ?? "") })),
        )}
      {select("cityId", t("city"), allCities, cities, (n) => onChange(pickLocation(value, "city", n)))}
      <Field id={qid} label={compact ? t("optional", { label: t("quarter") }) : t("quarter")} help={quarterHelp} error={quarterError}>
        <Input
          {...fieldAria(qid, quarterError, !!quarterHelp)}
          list={quarterItems.length ? `${qid}-list` : undefined}
          autoComplete="off"
          maxLength={100}
          disabled={!value.cityId}
          value={value.quarterText}
          onChange={(e) => onChange(setQuarter(value, e.target.value, quarterItems, locale))}
        />
        {quarterItems.length > 0 && (
          <datalist id={`${qid}-list`}>
            {quarterItems.map((q) => (
              <option key={q.id} value={locName(q, locale)} />
            ))}
          </datalist>
        )}
      </Field>
      <div className="sm:col-span-2">
        <QuoteLine state={quote} place={place} exact={!!value.cityId} />
      </div>
    </div>
  );
}
