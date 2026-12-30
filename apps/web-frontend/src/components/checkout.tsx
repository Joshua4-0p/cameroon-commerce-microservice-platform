"use client";

import type { AddressInput, AddressListResponse, CheckoutInput, OrderView, SavedAddress, ShippingQuoteResponse } from "@repo/contracts";
import { MAX_ADDRESSES_PER_USER } from "@repo/contracts/constants";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { AddressFields } from "@/components/address-fields";
import { FormError } from "@/components/form-field";
import { RowsPlaceholder } from "@/components/rows-placeholder";
import { useUser } from "@/components/session-provider";
import { QuoteLine, useShippingQuote } from "@/components/shipping-quote";
import { BookCover } from "@/components/shop/book-cover";
import { CartStatus, useEditionLabel } from "@/components/shop/cart-lines";
import { Totals } from "@/components/shop/totals";
import { Button, buttonVariants } from "@/components/ui/button";
import { type AddressField, type AddressFormValue, addressApiErrors, addressErrors, emptyAddress, fromSaved, toAddressBody } from "@/lib/address";
import { ApiRequestError, api } from "@/lib/api";
import { blocking, cartStore, checkoutError, idempotencyKeys, placeOrder, type StockProblem, stockProblems } from "@/lib/cart";
import { useCart } from "@/lib/use-cart";
import { formatXaf } from "@/lib/format";
import { childrenQuery, etaText, type LocationValue, loadLocations, locName, parseShipTo, quoteInput, REGIONS, SHIP_TO_COOKIE } from "@/lib/locations";
import { formatPhone, phoneDigits } from "@/lib/phone";
import { cn } from "@/lib/utils";

const NEW = "new";

/** The product page's "Deliver to" place prefills a new address (T4b). */
const shipTo = () =>
  typeof document === "undefined" ? null : parseShipTo(document.cookie.match(new RegExp(`(?:^|; )${SHIP_TO_COOKIE}=([^;]*)`))?.[1]);

/** One line per part of a delivery address, in the page's language. */
function savedLines(a: SavedAddress, locale: string) {
  const n = (x?: { name: string; nameEn?: string }) => (x ? locName(x, locale) : undefined);
  return {
    name: a.label,
    place: [a.quarter ? n(a.quarter) : a.quarterText, n(a.city)].filter(Boolean).join(", "),
    area: [n(a.subdivision), n(a.division), n(a.region)].filter(Boolean).join(", "),
    landmark: a.landmark,
    recipient: `${a.recipientName}, +237 ${formatPhone(phoneDigits(a.recipientPhone))}`,
  };
}

/** City, division and region names of a typed (unsaved) address, from the lists the picker already loaded. */
function useTypedPlace(v: LocationValue | null, locale: string) {
  const [names, setNames] = useState<{ key: string; city: string; area: string } | null>(null);
  const key = v ? `${v.regionId}/${v.divisionId}/${v.cityId}` : "";
  useEffect(() => {
    if (!v) return;
    let live = true;
    Promise.all([loadLocations(REGIONS), loadLocations(childrenQuery(v.regionId)), loadLocations(childrenQuery(v.divisionId, "CITY"))]).then(
      ([r, d, c]) => {
        const n = (list: { id: string; name: string; nameEn?: string }[], id: string) => {
          const x = list.find((i) => i.id === id);
          return x ? locName(x, locale) : "";
        };
        if (live) setNames({ key, city: n(c, v.cityId), area: [n(d, v.divisionId), n(r, v.regionId)].filter(Boolean).join(", ") });
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [v, key, locale]);
  return names?.key === key ? names : null;
}

/**
 * Checkout (G1, U4) on the focused layout: 1) delivery address — a saved one (default preselected) or a new one,
 * optionally saved to the address book — with its live fee; 2) review — address with landmark, items, subtotal +
 * delivery + total — then "Pay".
 *
 * "Pay" places the order (POST /checkout: PENDING_PAYMENT, copies reserved) and opens its page, where the Mobile Money
 * step (Phase 6) takes the payment.
 */
export function Checkout() {
  const t = useTranslations("checkout");
  const tc = useTranslations("cart");
  const ta = useTranslations("addressForm");
  const te = useTranslations("errors");
  const tsh = useTranslations("shipping");
  const locale = useLocale();
  const user = useUser();
  const router = useRouter();
  const { cart, status } = useCart();
  const edition = useEditionLabel();

  useEffect(() => void cartStore.load(true), []); // prices and stock as they are now

  const [addresses, setAddresses] = useState<SavedAddress[] | "error" | null>(null);
  const [choice, setChoice] = useState<string | null>(null);
  const loadAddresses = () =>
    api<AddressListResponse>("/me/addresses").then(
      (r) => {
        setAddresses(r.items);
        setChoice((c) => (c && (c === NEW || r.items.some((a) => a.id === c)) ? c : (r.items.find((a) => a.isDefault) ?? r.items[0])?.id ?? NEW));
      },
      () => setAddresses("error"),
    );
  useEffect(() => void loadAddresses(), []); // once
  const list = Array.isArray(addresses) ? addresses : [];
  const selected = list.find((a) => a.id === choice);

  const [form, setForm] = useState<AddressFormValue>(() => ({ ...emptyAddress(user), ...shipTo() }));
  const [save, setSave] = useState(true);
  const [submitted, setSubmitted] = useState(false);
  const [server, setServer] = useState<{ fields: AddressField[]; texts: Partial<Record<AddressField, string>> }>({ fields: [], texts: {} });
  const [typedQuote, setTypedQuote] = useState<ShippingQuoteResponse | null>(null);
  const savedQuote = useShippingQuote(selected ? quoteInput(fromSaved(selected, locale)) : null);
  const quote = choice === NEW ? typedQuote : savedQuote.status === "ok" ? savedQuote.quote : null;

  const [step, setStep] = useState<"address" | "review">("address");
  const [typed, setTyped] = useState<AddressInput | null>(null);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string>();
  const formRef = useRef<HTMLFormElement>(null);
  // A new step replaces the old one: move focus to its heading (keyboard and screen-reader users would land on <body>).
  const stepHeading = useRef<HTMLHeadingElement>(null);
  const firstStep = useRef(true);
  useEffect(() => {
    if (firstStep.current) firstStep.current = false;
    else stepHeading.current?.focus();
  }, [step]);
  const [focusTick, setFocusTick] = useState(0);
  useEffect(() => {
    if (focusTick) formRef.current?.querySelector<HTMLElement>("[aria-invalid='true']")?.focus();
  }, [focusTick]);

  const invalid = [...new Set([...(submitted ? addressErrors(form) : []), ...server.fields])];
  const changeForm = (v: AddressFormValue) => {
    setForm(v);
    setServer({ fields: [], texts: {} });
    setFormError(undefined);
  };
  /** A 400 on an address: flag its fields on the address step. */
  const addressRefused = (body: ApiRequestError["body"]) => {
    const { fields, places } = addressApiErrors(body);
    setStep("address");
    setChoice(NEW);
    setSubmitted(true);
    setServer({ fields, texts: Object.fromEntries(Object.entries(places).map(([f, why]) => [f, ta(`errors.${why}`)])) });
    if (!fields.length) setFormError(t("addressRefused"));
    setFocusTick((n) => n + 1);
  };

  async function continueToReview(e: React.FormEvent) {
    e.preventDefault();
    setFormError(undefined);
    if (choice !== NEW) return setStep("review");
    setSubmitted(true);
    if (addressErrors(form).length) return setFocusTick((n) => n + 1);
    const body = toAddressBody({ ...form, isDefault: list.length === 0 });
    if (!save || list.length >= MAX_ADDRESSES_PER_USER) {
      setTyped(body);
      return setStep("review");
    }
    setBusy(true);
    try {
      const a = await api<SavedAddress>("/me/addresses", { method: "POST", body });
      setAddresses([...list, a]);
      setChoice(a.id);
      setStep("review");
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 400) addressRefused(err.body);
      else setFormError(te(err instanceof ApiRequestError ? "generic" : "network"));
    } finally {
      setBusy(false);
    }
  }

  // ---- Pay ----
  const keys = useRef(idempotencyKeys());
  const [paying, setPaying] = useState(false);
  const [payError, setPayError] = useState<{ text: string; retry: boolean; orders?: boolean }>();
  const [problems, setProblems] = useState<StockProblem[] | null>(null);
  const [placed, setPlaced] = useState<OrderView | null>(null);
  const body: CheckoutInput | null = choice === NEW ? (typed && { address: typed }) : choice ? { addressId: choice } : null;
  // The attempt: the same cart and address keep the same Idempotency-Key, so a retry returns the same order.
  const attempt = JSON.stringify([cart.items.map((l) => [l.variantId, l.quantity]), body]);
  // T5b-review m5: an attempt that failed without an answer may still have placed the order (the cart then reads empty).
  // Sending it again with its key returns that order.
  const [unsure, setUnsure] = useState<{ body: CheckoutInput; key: string } | null>(null);

  async function pay(again: { body: CheckoutInput; key: string } | null = null) {
    const b = again?.body ?? body;
    if (paying || !b) return;
    const key = again?.key ?? keys.current.get(attempt);
    setPaying(true);
    setPayError(undefined);
    setProblems(null);
    try {
      const order = await placeOrder(b, key);
      keys.current.done();
      setUnsure(null);
      setPlaced(order);
      void cartStore.load(true); // the ordered lines left the cart (header count)
      router.push(`/account/orders/${order.id}?placed=1`); // the Mobile Money step
    } catch (e) {
      setUnsure(checkoutError(e).retry ? { body: b, key } : null);
      const short = stockProblems(e, cart.items);
      const why = checkoutError(e);
      if (short) {
        setProblems(short);
        void cartStore.load(true); // the cart page then marks the same lines
      } else if (why.key === "address" && choice === NEW && e instanceof ApiRequestError) addressRefused(e.body);
      else if (why.key === "addressGone") {
        setStep("address");
        setFormError(t("addressGone"));
        void loadAddresses();
      } else setPayError({ text: t(`errors.${why.key}`), retry: why.retry, orders: why.key === "tooManyPending" }); // a retry keeps the key: never a second order
    } finally {
      setPaying(false);
    }
  }

  const typedPlace = useTypedPlace(choice === NEW && step === "review" ? form : null, locale);

  if (placed)
    return (
      <div role="status" className="flex flex-col items-start gap-4 py-10">
        <p className="text-lg">{t("placed", { number: placed.number })}</p>
        <Link href={`/account/orders/${placed.id}?placed=1`} className={buttonVariants({ variant: "secondary" })}>
          {t("openOrder")}
        </Link>
      </div>
    );

  if (status !== "ready" || cart.items.length === 0)
    return (
      <div className="flex flex-col gap-6">
        <h1 className="text-[28px] md:text-[40px]">{t("title")}</h1>
        {status === "ready" && unsure && (
          <div role="status" className="flex flex-col items-start gap-3">
            <p>{t("maybePlaced")}</p>
            <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
              <Button variant="secondary" disabled={paying} onClick={() => void pay(unsure)}>
                {t("checkOrder")}
              </Button>
              <Link href="/account/orders" className="text-sm underline underline-offset-4 hover:text-brand-700">
                {t("myOrders")}
              </Link>
            </div>
            <FormError message={payError?.text} />
          </div>
        )}
        <CartStatus />
      </div>
    );

  const fix = cart.items.some(blocking);
  const noRate = choice === NEW ? false : savedQuote.status === "noRate";
  const steps = [t("stepAddress"), t("stepReview")];

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-3">
        <h1 className="text-[28px] md:text-[40px]">{t("title")}</h1>
        <ol className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
          {steps.map((s, i) => {
            const current = (i === 0) === (step === "address");
            return (
              <li key={s} aria-current={current ? "step" : undefined} className={cn(current ? "font-medium" : "text-muted-foreground")}>
                {`${i + 1}. ${s}`}
              </li>
            );
          })}
        </ol>
      </div>

      <div className="grid items-start gap-8 lg:grid-cols-[1fr_380px] lg:gap-12">
        {/* Order summary: first on phones (totals before Pay), right column on desktop */}
        <section aria-label={t("summary")} className="flex flex-col gap-4 rounded-3xl bg-muted p-6 lg:order-last lg:sticky lg:top-8">
          <ul className="flex flex-col gap-4">
            {cart.items.map((l) => (
              <li key={l.variantId} className="flex gap-3 text-sm">
                <BookCover src={l.imageUrl} alt="" sizes="56px" className="w-14 shrink-0 bg-white" />
                <div className="min-w-0 flex-1">
                  <p className="line-clamp-2 font-medium">{l.title}</p>
                  <p className="text-muted-foreground">{edition(l)}</p>
                  <p className="text-muted-foreground tabular-nums">{t("qtyTimes", { quantity: l.quantity, price: formatXaf(l.unitPriceXaf) })}</p>
                  {l.issue && <p className="text-danger">{l.issue === "INSUFFICIENT_STOCK" ? tc("issues.INSUFFICIENT_STOCK", { count: l.available }) : tc(`issues.${l.issue}`)}</p>}
                </div>
                <p className="shrink-0 tabular-nums">{formatXaf(l.lineTotalXaf)}</p>
              </li>
            ))}
          </ul>
          <Link href="/cart" className="self-start text-sm underline underline-offset-4 outline-none hover:text-brand-700 focus-visible:ring-[3px] focus-visible:ring-ring">
            {t("editCart")}
          </Link>
          <Totals subtotalXaf={cart.subtotalXaf} feeXaf={quote?.feeXaf ?? null} />
          {fix && (
            <p role="alert" className="text-sm text-danger">
              {tc("fixFirst")}{" "}
              <Link href="/cart" className="font-medium text-foreground underline underline-offset-4">
                {t("backToCart")}
              </Link>
            </p>
          )}
        </section>

        {step === "address" ? (
          <form ref={formRef} onSubmit={continueToReview} noValidate className="flex flex-col gap-6">
            <h2 ref={stepHeading} tabIndex={-1} className="text-xl outline-none">
              {t("addressTitle")}
            </h2>
            {addresses === null ? (
              <RowsPlaceholder label={ta("loading")} />
            ) : addresses === "error" ? (
              <div role="alert" className="flex flex-col items-start gap-3">
                <p className="text-danger">{t("addressesError")}</p>
                <Button type="button" variant="secondary" onClick={() => void loadAddresses()}>
                  {tc("retry")}
                </Button>
              </div>
            ) : (
              <fieldset className="flex flex-col gap-3">
                <legend className="sr-only">{t("addressTitle")}</legend>
                {list.map((a) => {
                  const s = savedLines(a, locale);
                  return (
                    <label
                      key={a.id}
                      className={cn("flex cursor-pointer gap-3 rounded-xl border p-4 text-sm", choice === a.id ? "border-black" : "border-border hover:border-neutral-500")}
                    >
                      <input type="radio" name="address" className="mt-1 size-4 accent-black" checked={choice === a.id} onChange={() => setChoice(a.id)} />
                      <span className="flex flex-col gap-1">
                        <span className="flex flex-wrap items-center gap-2 font-medium">
                          {s.name || s.place}
                          {a.isDefault && <span className="rounded-full bg-black px-2.5 py-0.5 text-xs text-white">{t("default")}</span>}
                        </span>
                        {s.name && <span>{s.place}</span>}
                        <span className="text-muted-foreground">{s.area}</span>
                        <span>{t("landmark", { landmark: s.landmark })}</span>
                        <span className="text-muted-foreground">{s.recipient}</span>
                      </span>
                    </label>
                  );
                })}
                <label className={cn("flex cursor-pointer gap-3 rounded-xl border p-4 text-sm", choice === NEW ? "border-black" : "border-border hover:border-neutral-500")}>
                  <input type="radio" name="address" className="mt-1 size-4 accent-black" checked={choice === NEW} onChange={() => setChoice(NEW)} />
                  <span className="font-medium">{t("newAddress")}</span>
                </label>
              </fieldset>
            )}

            {selected && <QuoteLine state={savedQuote} place={savedLines(selected, locale).place} exact />}

            {choice === NEW && Array.isArray(addresses) && (
              <div className="flex flex-col gap-4">
                <AddressFields idPrefix="checkout" value={form} onChange={changeForm} invalid={invalid} messages={server.texts} onQuote={setTypedQuote} />
                <label className="flex items-start gap-3 text-sm">
                  <input
                    type="checkbox"
                    className="mt-0.5 size-4 accent-black"
                    checked={save && list.length < MAX_ADDRESSES_PER_USER}
                    disabled={list.length >= MAX_ADDRESSES_PER_USER}
                    onChange={(e) => setSave(e.target.checked)}
                  />
                  <span>
                    {t("saveAddress")}
                    {list.length >= MAX_ADDRESSES_PER_USER && <span className="block text-muted-foreground">{t("bookFull", { max: MAX_ADDRESSES_PER_USER })}</span>}
                  </span>
                </label>
              </div>
            )}

            <FormError message={formError} />
            {Array.isArray(addresses) && (
              <Button type="submit" size="lg" className="self-start" disabled={busy || noRate || fix}>
                {busy ? t("saving") : t("continue")}
              </Button>
            )}
          </form>
        ) : (
          <div className="flex flex-col gap-6">
            <section className="flex flex-col gap-3 rounded-xl border border-border p-5 text-sm">
              <div className="flex items-center justify-between gap-4">
                <h2 ref={stepHeading} tabIndex={-1} className="text-xl outline-none">
                  {t("deliveryTitle")}
                </h2>
                <button
                  type="button"
                  onClick={() => setStep("address")}
                  className="underline underline-offset-4 outline-none hover:text-brand-700 focus-visible:ring-[3px] focus-visible:ring-ring"
                >
                  {t("change")}
                </button>
              </div>
              {selected ? (
                (() => {
                  const s = savedLines(selected, locale);
                  return (
                    <div className="flex flex-col gap-1">
                      <p>{s.place}</p>
                      <p className="text-muted-foreground">{s.area}</p>
                      <p>{t("landmark", { landmark: s.landmark })}</p>
                      <p className="text-muted-foreground">{s.recipient}</p>
                    </div>
                  );
                })()
              ) : (
                <div className="flex flex-col gap-1">
                  <p>{[form.quarterText.trim(), typedPlace?.city].filter(Boolean).join(", ")}</p>
                  <p className="text-muted-foreground">{typedPlace?.area}</p>
                  <p>{t("landmark", { landmark: form.landmark.trim() })}</p>
                  <p className="text-muted-foreground">{`${form.recipientName.trim()}, +237 ${formatPhone(form.phone)}`}</p>
                </div>
              )}
              {quote ? (
                <p className="font-medium">{t("eta", { eta: etaText(tsh, quote.etaMinDays, quote.etaMaxDays) })}</p>
              ) : choice !== NEW && savedQuote.status === "loading" ? (
                <p className="text-muted-foreground">{tsh("quoteLoading")}</p>
              ) : (
                <p className="text-danger">{t("noQuote")}</p>
              )}
            </section>

            {problems && (
              <div role="alert" className="flex flex-col gap-3 rounded-xl border border-danger/30 bg-danger/5 p-5 text-sm">
                <p className="font-medium text-danger">{t("stockTitle")}</p>
                <ul className="list-disc pl-5">
                  {problems.map((p) => (
                    <li key={p.variantId}>
                      {t("stockLine", {
                        book: p.line ? `${p.line.title} (${edition(p.line)})` : t("unknownBook"),
                        left: p.available > 0 ? t("stockLeft", { available: p.available, requested: p.requested }) : t("stockNone"),
                      })}
                    </li>
                  ))}
                </ul>
                <p>{t("stockHelp")}</p>
                <Link href="/cart" className={cn(buttonVariants({ variant: "secondary" }), "self-start")}>
                  {t("backToCart")}
                </Link>
              </div>
            )}

            <Button size="lg" className="w-full" disabled={paying || !body || !quote || fix} onClick={() => void pay()}>
              {paying ? t("paying") : t("pay", { total: formatXaf(cart.subtotalXaf + (quote?.feeXaf ?? 0)) })}
            </Button>
            {payError && (
              <div className="flex flex-col items-start gap-3">
                <FormError message={payError.text} />
                {(payError.retry || payError.orders) && (
                  <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
                    {payError.retry && (
                      <Button variant="secondary" disabled={paying} onClick={() => void pay()}>
                        {tc("retry")}
                      </Button>
                    )}
                    {/* T5b-review m5: the order may have landed anyway: point to My orders now, a reload would show only an empty cart */}
                    <Link href="/account/orders" className="text-sm underline underline-offset-4 hover:text-brand-700">
                      {t("myOrders")}
                    </Link>
                  </div>
                )}
              </div>
            )}
            <p className="text-sm text-muted-foreground">{t("payNote")}</p>
          </div>
        )}
      </div>
    </div>
  );
}
