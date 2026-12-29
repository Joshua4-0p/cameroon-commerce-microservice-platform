import type { AddressListResponse, LocationListResponse, LocationNode, ShippingQuoteResponse } from "@repo/contracts";
import { CSRF_HEADER } from "@repo/contracts/constants";
import { Truck } from "lucide-react";
import { cacheLife } from "next/cache";
import { cookies } from "next/headers";
import { useTranslations } from "next-intl";
import { getLocale } from "next-intl/server";
import { ChangeDeliveryCity } from "@/components/shop/delivery-city";
import { fromSaved } from "@/lib/address";
import { formatXaf } from "@/lib/format";
import { etaText, type LocationValue, locName, parseShipTo, quoteInput, SHIP_TO_COOKIE } from "@/lib/locations";
import { API_INTERNAL_URL, getSession, SERVER_FETCH_TIMEOUT_MS } from "@/lib/session";

/** Quote for one place (rates change rarely: cached a few minutes; checkout always quotes live). null = no rate / bad ids. */
async function quoteFor(body: string): Promise<ShippingQuoteResponse | null> {
  "use cache";
  cacheLife("minutes");
  const res = await fetch(`${API_INTERNAL_URL}/shipping/quote`, { method: "POST", headers: { "content-type": "application/json", [CSRF_HEADER]: "1" }, body, signal: AbortSignal.timeout(SERVER_FETCH_TIMEOUT_MS) });
  if (res.status === 400 || res.status === 404 || res.status === 409) return null;
  if (!res.ok) throw new Error(`quote failed: ${res.status}`); // thrown, so a failure is not cached
  return res.json();
}

/** The node itself (last of its path), for its name in the page's language. */
async function locationNode(id: string): Promise<LocationNode | null> {
  "use cache";
  cacheLife("hours");
  const res = await fetch(`${API_INTERNAL_URL}/locations/${encodeURIComponent(id)}/path`, { signal: AbortSignal.timeout(SERVER_FETCH_TIMEOUT_MS) });
  if (res.status === 400 || res.status === 404) return null;
  if (!res.ok) throw new Error(`location path failed: ${res.status}`);
  return ((await res.json()) as LocationListResponse).items.at(-1) ?? null;
}

async function defaultAddress(cookie: string, locale: string): Promise<{ loc: LocationValue; place: string } | null> {
  const res = await fetch(`${API_INTERNAL_URL}/me/addresses`, { headers: { cookie }, cache: "no-store", signal: AbortSignal.timeout(SERVER_FETCH_TIMEOUT_MS) });
  if (!res.ok) return null;
  const a = ((await res.json()) as AddressListResponse).items.find((x) => x.isDefault);
  return a ? { loc: fromSaved(a, locale), place: a.quarter ? locName(a.quarter, locale) : a.quarterText || locName(a.city, locale) } : null;
}

/**
 * The place to deliver to and its quote: the place chosen with "Change" (cookie), otherwise the signed-in customer's
 * default address. null = no place yet; `quote` null = no rate there, or the quote failed.
 */
export async function deliveryQuote(): Promise<{ place: string; quote: ShippingQuoteResponse | null } | null> {
  const [jar, { user }, locale] = await Promise.all([cookies(), getSession(), getLocale()]);
  const chosen = parseShipTo(jar.get(SHIP_TO_COOKIE)?.value);
  let target: { loc: LocationValue; place: string } | null = null;
  try {
    if (chosen) {
      const city = await locationNode(chosen.cityId);
      target = { loc: chosen, place: chosen.quarterText.trim() || (city ? locName(city, locale) : "") };
    } else if (user) target = await defaultAddress(jar.toString(), locale);
  } catch {
    target = null;
  }
  const input = target && quoteInput(target.loc);
  const quote = input ? await quoteFor(JSON.stringify(input)).catch(() => null) : null;
  return target ? { place: target.place, quote } : null;
}

/** "Livraison à Bonamoussadi : 1 000 FCFA, 1–2 jours", or why there is no fee yet. */
export function EstimateText({ estimate }: { estimate: Awaited<ReturnType<typeof deliveryQuote>> }) {
  const t = useTranslations("shipping");
  const q = estimate?.quote;
  return <p>{q ? t("quoteTo", { place: estimate.place, fee: formatXaf(q.feeXaf), eta: etaText(t, q.etaMinDays, q.etaMaxDays) }) : t(estimate ? "quoteError" : "deliveryPrompt")}</p>;
}

/**
 * §11.5 product page delivery estimate (U4, F08). Rendered on the server inside a Suspense boundary; only the
 * "Change" button and its lazily loaded picker are client code.
 */
export async function DeliveryEstimate() {
  const estimate = await deliveryQuote();
  return (
    <li className="flex items-start gap-3 [&_svg]:size-5">
      <Truck aria-hidden strokeWidth={1.5} className="shrink-0" />
      <div className="flex flex-col items-start gap-1">
        <EstimateText estimate={estimate} />
        <ChangeDeliveryCity hasPlace={!!estimate} />
      </div>
    </li>
  );
}
