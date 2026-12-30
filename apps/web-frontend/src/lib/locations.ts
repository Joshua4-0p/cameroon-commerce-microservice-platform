// zod-free: runs in the address form, the product page's delivery picker and the admin.
import type { LocationListResponse, LocationNode, ShippingQuoteInput, ShippingQuoteResponse } from "@repo/contracts";
import type { LocationLevel } from "@repo/contracts/constants";
import { api } from "./api";

/** Display name: the English name in English when there is one, otherwise the official (French) name. */
export const locName = (n: Pick<LocationNode, "name" | "nameEn">, locale: string) => (locale === "en" && n.nameEn) || n.name;

/** Siblings in display order: sortOrder, then the name in the page's language (the API sorts by the French name). */
export const byDisplayName = (locale: string) => (a: LocationNode, b: LocationNode) =>
  a.sortOrder - b.sortOrder || locName(a, locale).localeCompare(locName(b, locale), locale);

/** Case, accents and punctuation ignored ("Bépanda" = "bepanda"), like the backend's slug match of typed quarters. */
export const normName = (s: string) =>
  s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** Where the parcel goes, as the form holds it ("" = not chosen). `quarterText` is what the quarter box shows. */
export interface LocationValue {
  regionId: string;
  divisionId: string;
  subdivisionId: string;
  cityId: string;
  quarterId: string;
  quarterText: string;
}
export const EMPTY_LOCATION: LocationValue = { regionId: "", divisionId: "", subdivisionId: "", cityId: "", quarterId: "", quarterText: "" };

/**
 * One select changed: everything below it is cleared. The optional sub-division has two exceptions:
 * - picking a city fills in the sub-division it hangs under (a city directly under its division, like Douala, keeps
 *   whatever sub-division was chosen: it is only a hint for the rider);
 * - changing the sub-division keeps the city when it is still valid there (`keepCity`).
 */
export function pickLocation(
  v: LocationValue,
  level: "region" | "division" | "subdivision" | "city",
  node: Pick<LocationNode, "id" | "parentId"> | null,
  opts: { keepCity?: boolean } = {},
): LocationValue {
  const id = node?.id ?? "";
  const noQuarter = { quarterId: "", quarterText: "" };
  switch (level) {
    case "region":
      return { ...EMPTY_LOCATION, regionId: id };
    case "division":
      return { ...EMPTY_LOCATION, regionId: v.regionId, divisionId: id };
    case "subdivision":
      return opts.keepCity ? { ...v, subdivisionId: id } : { ...v, subdivisionId: id, cityId: "", ...noQuarter };
    case "city": {
      const underSub = node?.parentId && node.parentId !== v.divisionId;
      return { ...v, cityId: id, subdivisionId: underSub ? node.parentId! : v.subdivisionId, ...noQuarter };
    }
  }
}

/** A city fits a sub-division when it hangs under it or directly under the division (Douala, Yaoundé); "" = any. */
export const cityFits = (c: Pick<LocationNode, "parentId">, divisionId: string, subdivisionId: string) =>
  !subdivisionId || c.parentId === subdivisionId || c.parentId === divisionId;

/**
 * The city select's options: the division's cities, narrowed to the chosen sub-division. `compact` (no sub-division
 * select) never narrows: a sub-division filled in by an earlier city pick would otherwise hide the other cities.
 */
export const cityOptions = (cities: readonly LocationNode[], v: LocationValue, compact?: boolean) =>
  cities.filter((c) => cityFits(c, v.divisionId, compact ? "" : v.subdivisionId));

/** The quarter box changed: typed text, or a name picked from the list (then it carries the quarter's id). */
export function setQuarter(v: LocationValue, text: string, quarters: readonly LocationNode[], locale: string): LocationValue {
  const n = normName(text);
  const match = n ? quarters.find((q) => [locName(q, locale), q.name, q.nameEn ?? ""].some((s) => normName(s) === n)) : undefined;
  return { ...v, quarterText: text, quarterId: match?.id ?? "" };
}

/** Body of POST /shipping/quote for what is chosen so far (null before the region); parents always come with a child. */
export function quoteInput(v: LocationValue): ShippingQuoteInput | null {
  if (!v.regionId) return null;
  const d = v.divisionId;
  const c = d && v.cityId;
  const text = v.quarterText.trim();
  const input: ShippingQuoteInput = { regionId: v.regionId };
  if (d) input.divisionId = d;
  if (d && v.subdivisionId) input.subdivisionId = v.subdivisionId;
  if (c) input.cityId = c;
  if (c && v.quarterId) input.quarterId = v.quarterId;
  else if (c && text) input.quarterText = text;
  return input;
}

// ---- Gateway calls (public, browser-cached 5 min by the gateway's Cache-Control) ----

/** The region list is the root's children; the root (Cameroun) is the only node without a parent. */
export const REGIONS = "regions";
const lists = new Map<string, Promise<LocationNode[]>>();

/** `query` = REGIONS or a GET /locations query string ("parentId=…", "parentId=…&level=CITY"). One request per query per tab. */
export function loadLocations(query: string): Promise<LocationNode[]> {
  let p = lists.get(query);
  if (!p) {
    p =
      query === REGIONS
        ? loadLocations("").then(([root]) => (root ? loadLocations(`parentId=${encodeURIComponent(root.id)}`) : []))
        : api<LocationListResponse>(`/locations${query ? `?${query}` : ""}`).then((r) => r.items);
    lists.set(query, p);
    p.catch(() => lists.delete(query)); // a failed list is fetched again next time
  }
  return p;
}

export const childrenQuery = (parentId: string, level?: LocationLevel) =>
  `parentId=${encodeURIComponent(parentId)}${level ? `&level=${level}` : ""}`;

export const fetchQuote = (input: ShippingQuoteInput) => api<ShippingQuoteResponse>("/shipping/quote", { method: "POST", body: input });

export const QUOTE_DELAY_MS = 400;

/**
 * Debounce for the live quote: `run(key, isCurrent)` fires once, `delay` ms after the last change; an empty key
 * (nothing to quote) only cancels. `isCurrent()` turns false once the address changed again or the form is gone,
 * so a late answer for an old address is dropped.
 */
export function quoteTrigger(run: (key: string, isCurrent: () => boolean) => void, delay = QUOTE_DELAY_MS) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let latest = "";
  return {
    push(key: string) {
      latest = key;
      clearTimeout(timer);
      if (key) timer = setTimeout(() => run(key, () => latest === key), delay);
    },
    cancel() {
      latest = "";
      clearTimeout(timer);
    },
  };
}

type Translate = (key: string, values?: Record<string, string | number>) => string;
/** "1–2 jours" / "2 days" / "same day" (messages `etaSame` / `etaRange` of the `shipping` namespace). */
export const etaText = (t: Translate, min: number, max: number) => (min === max ? t("etaSame", { days: min }) : t("etaRange", { min, max }));

// ---- Product page "Deliver to" choice: a cookie written by the picker, read by the server ----

export const SHIP_TO_COOKIE = "ship_to";
const LOCATION_KEYS = ["regionId", "divisionId", "subdivisionId", "cityId", "quarterId", "quarterText"] as const;

/** The chosen place (a city at least), or null when the cookie is missing or malformed; the gateway validates the ids. */
export function parseShipTo(raw: string | undefined): LocationValue | null {
  if (!raw) return null;
  try {
    const v: unknown = JSON.parse(raw.startsWith("%7B") ? decodeURIComponent(raw) : raw);
    if (!v || typeof v !== "object") return null;
    const out = { ...EMPTY_LOCATION };
    for (const k of LOCATION_KEYS) {
      const x = (v as Record<string, unknown>)[k] ?? "";
      if (typeof x !== "string" || x.length > 100) return null;
      out[k] = x;
    }
    return out.regionId && out.divisionId && out.cityId ? out : null;
  } catch {
    return null;
  }
}

export const shipToCookie = (v: LocationValue) => `${SHIP_TO_COOKIE}=${encodeURIComponent(JSON.stringify(v))}; Path=/; Max-Age=31536000; SameSite=Lax`;
