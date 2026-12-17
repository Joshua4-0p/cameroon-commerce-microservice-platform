"use client";

import type { MePaymentEvent, PaymentOptionsView, PaymentView } from "@repo/contracts";
import { ME_NAMESPACE, PAYMENT_CHANNELS, type PaymentChannel } from "@repo/contracts/constants";
import { LoaderCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { FormError } from "@/components/form-field";
import { PhoneInput } from "@/components/phone-input";
import { Button } from "@/components/ui/button";
import { formatXaf } from "@/lib/format";
import { canStart, channelFor, clockSkew, nextPoll, paymentApi, paymentScreen, paymentStarter, pushedPayment, remaining } from "@/lib/payment";
import { formatPhone, phoneDigits } from "@/lib/phone";
import { cn } from "@/lib/utils";

export interface PaymentStepProps {
  orderId: string;
  orderNumber: string;
  totalXaf: number;
  /** End of the order's payment window, formatted ("13:34"): shown after an expired attempt. */
  reservedUntil: string;
  /** The account's phone (E.164): the payer number until the customer types another one. */
  accountPhone?: string;
  /** The order's latest attempt, read by the page: a reload resumes its waiting screen (F06). */
  latest: PaymentView | null;
  options: PaymentOptionsView | null;
  /** Date.now() on the server when the page was rendered: corrects a phone's wrong clock (countdown, re-check window). */
  serverNow: number;
}

/**
 * Pay an order by Mobile Money (S4, F05, F06, U5), on the order page while it is PENDING_PAYMENT. The payer's number
 * (prefilled, editable) pre-selects its operator; "Pay" asks Campay to send the prompt; the waiting screen shows the
 * USSD code and a countdown; the outcome is pushed on /me (Phase 7), with polling as the fallback (every 3 s while the
 * socket is down, 15 s while it is up); then success, failed or expired (start again with a new Idempotency-Key) or
 * refund. On success the page is re-read: it then shows the order as paid.
 */
export function PaymentStep({ orderId, orderNumber, totalXaf, reservedUntil, accountPhone, latest, options, serverNow }: PaymentStepProps) {
  const t = useTranslations("payment");
  const router = useRouter();
  const [payment, setPayment] = useState(latest);
  const screen = paymentScreen(payment);

  const [phone, setPhone] = useState(() => phoneDigits(latest?.payerPhone ?? accountPhone ?? ""));
  const [channel, setChannel] = useState<PaymentChannel | null>(() => latest?.channel ?? channelFor(phone, null));
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [startPayment] = useState(() => paymentStarter(orderId));
  const [skew] = useState(() => clockSkew(serverNow, Date.now()));

  const changePhone = (digits: string) => {
    setPhone(digits);
    setChannel((c) => channelFor(digits, c));
    setError(undefined);
  };

  // Each screen replaces the previous one: move focus to its heading (screen readers announce the new state).
  const heading = useRef<HTMLHeadingElement>(null);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) first.current = false;
    else heading.current?.focus();
    if (screen === "success" || screen === "refund") router.refresh(); // the order is now PAID (or flagged): re-read the page
  }, [screen, router]);

  // Phase 7 push: any payment event of this order (this attempt, or an older one approved late) is fetched and shown;
  // pushedPayment() keeps a stale failure of another attempt off the screen. The order's own status changes re-read the
  // page (OrderLive). On every (re)connect the shown attempt is asked again: pushes sent meanwhile are not replayed.
  const id = payment?.id;
  const [pushed, setPushed] = useState(false);
  const shownId = useRef(id);
  useEffect(() => {
    shownId.current = id;
  }, [id]);
  useEffect(() => {
    let stop = false;
    let off: (() => void) | undefined;
    const show = (paymentId: string | undefined) =>
      paymentId &&
      paymentApi.get(paymentId).then(
        (p) => !stop && setPayment((shown) => pushedPayment(shown, p)),
        () => undefined, // the poll catches up
      );
    const onPayment = (e: MePaymentEvent) => e.orderId === orderId && void show(e.paymentId);
    void import("@/lib/realtime").then(({ listen }) => {
      if (stop) return;
      off = listen(ME_NAMESPACE, {
        on: { "payment.succeeded": onPayment, "payment.failed": onPayment },
        onConnected: (c) => {
          setPushed(c);
          if (c) void show(shownId.current);
        },
      });
    });
    return () => {
      stop = true;
      off?.();
    };
  }, [orderId]);

  // F06 fallback: ask for the status every 3 s while waiting or confirming (every 15 s once expired, for as long as the
  // backend re-checks), every 15 s (30 s) while pushes arrive; one request at a time, backing off while requests fail.
  const expiresAt = payment?.expiresAt ?? "";
  useEffect(() => {
    if (!id) return;
    let stop = false;
    let errors = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const next = () => {
      const ms = nextPoll(screen, expiresAt, Date.now() + skew, errors, pushed);
      if (!stop && ms !== null) timer = setTimeout(tick, ms);
    };
    const tick = async () => {
      try {
        const p = await paymentApi.get(id);
        errors = 0;
        if (!stop) setPayment(p);
      } catch {
        errors++; // offline for a moment: keep asking, less often
      }
      next();
    };
    next();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [id, screen, expiresAt, skew, pushed]);

  // Countdown to the end of the wait, in server time.
  const [now, setNow] = useState(() => Date.now() + skew);
  useEffect(() => {
    if (screen !== "waiting") return;
    const tick = () => setNow(Date.now() + skew);
    const first = setTimeout(tick); // `now` may date from the form screen
    const timer = setInterval(tick, 1000);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [screen, skew]);

  async function start(e: React.FormEvent) {
    e.preventDefault();
    setSubmitted(true);
    if (busy || phone.length !== 9 || !channel) return;
    setBusy(true);
    setError(undefined);
    try {
      const r = await startPayment(channel, phone);
      if ("payment" in r) return setPayment(r.payment);
      const why = r.error;
      if (why.do === "retry" || why.do === "show") setError(t(`errors.${why.key}`)); // retry: "Pay" again keeps the key
      else if (why.do === "reload") router.refresh();
      else {
        // an attempt already waits (resume it), or one succeeded and the order is being updated
        if (why.do === "latest") router.refresh();
        const p = await (why.do === "resume" ? paymentApi.get(why.paymentId) : paymentApi.latest(orderId)).catch(() => null);
        if (p) setPayment(p);
        else setError(t("errors.network"));
      }
    } finally {
      setBusy(false);
    }
  }

  const operator = (c: PaymentChannel) => t(`channels.${c}`);
  const testAmount = payment?.testMode ? payment.chargedXaf : options?.testMode ? options.testAmountXaf : undefined;
  const banner = testAmount !== undefined && (
    <p className="rounded-xl border border-warning/40 bg-warning/10 px-4 py-3 text-sm">
      <span className="font-medium">{t("testMode")}</span> {t("testAmount", { amount: formatXaf(testAmount), total: formatXaf(totalXaf) })}
    </p>
  );
  const h2 = "text-xl outline-none";
  const spinner = <LoaderCircle aria-hidden strokeWidth={1.5} className="size-6 shrink-0 motion-safe:animate-spin" />;

  if (payment && screen === "waiting") {
    const left = remaining(payment.expiresAt, now);
    return (
      <section className="flex flex-col gap-4 rounded-xl border border-border p-5 md:p-6" aria-label={t("title")}>
        <div className="flex items-center gap-3">
          {spinner}
          <h2 ref={heading} tabIndex={-1} className={h2}>
            {t("waitingTitle")}
          </h2>
        </div>
        {banner}
        <p>
          {t("waitingText", { amount: formatXaf(payment.chargedXaf), phone: formatPhone(phoneDigits(payment.payerPhone)), operator: operator(payment.channel) })}
        </p>
        {payment.ussdCode && (
          <p className="text-sm">
            {t.rich("ussd", { code: () => <span className="font-mono text-base font-medium">{payment.ussdCode}</span> })}
          </p>
        )}
        <p role="timer" className="text-lg font-medium tabular-nums" suppressHydrationWarning>
          {left ? t("timeLeft", { time: left }) : t("checking")}
        </p>
        <p className="text-sm text-muted-foreground">{t("keepOpen")}</p>
      </section>
    );
  }

  if (payment && (screen === "confirming" || screen === "success"))
    return (
      <section role="status" className="flex items-center gap-3 rounded-xl bg-success/10 p-5 text-success" aria-label={t("title")}>
        {screen === "confirming" && spinner}
        <h2 ref={heading} tabIndex={-1} className="font-medium outline-none">
          {screen === "confirming" ? t("confirmingTitle") : t("successTitle", { number: orderNumber })}
        </h2>
      </section>
    );

  // No attempt yet, or the last one failed, expired or must be refunded: say what happened, then the form (U5).
  const phoneBad = submitted && phone.length !== 9;
  const guessed = channel && channelFor(phone, null) === channel;
  return (
    <section className="flex flex-col gap-5 rounded-xl border border-border p-5 md:p-6" aria-label={t("title")}>
      {payment && (screen === "failed" || screen === "expired" || screen === "refund") ? (
        <div role="alert" className={cn("flex flex-col gap-2 rounded-xl p-4 text-sm", screen === "refund" ? "bg-muted" : "border border-danger/30 bg-danger/5")}>
          <h2 ref={heading} tabIndex={-1} className="text-base font-medium outline-none">
            {t(`${screen}Title`)}
          </h2>
          {screen === "refund" ? (
            <>
              <p>{t("refundText", { amount: formatXaf(payment.chargedXaf), phone: formatPhone(phoneDigits(payment.payerPhone)) })}</p>
              <a href="#contact" className="self-start font-medium underline underline-offset-4 hover:text-brand-700">
                {t("contact")}
              </a>
            </>
          ) : (
            <p>{screen === "failed" ? t("failedText") : t("expiredText", { time: reservedUntil })}</p>
          )}
        </div>
      ) : (
        <h2 ref={heading} tabIndex={-1} className={h2}>
          {t("title")}
        </h2>
      )}
      {canStart(payment) && (
        <form onSubmit={start} noValidate className="flex flex-col gap-5">
          {payment && <h3 className="text-xl">{t("again")}</h3>}
          {banner}
          <div className="flex flex-col gap-2">
            <label htmlFor="payer-phone" className="text-sm font-medium">
              {t("phoneLabel")}
            </label>
            <PhoneInput id="payer-phone" value={phone} onChange={changePhone} aria-invalid={phoneBad || undefined} aria-describedby="payer-phone-help" />
            <p id="payer-phone-help" className={cn("text-sm", phoneBad ? "text-danger" : "text-muted-foreground")}>
              {phoneBad ? t("phoneInvalid") : t("phoneHelp")}
            </p>
          </div>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-2 text-sm font-medium">{t("operator")}</legend>
            <div className="grid gap-3 sm:grid-cols-2">
              {PAYMENT_CHANNELS.map((c) => (
                <label
                  key={c}
                  className={cn("flex cursor-pointer items-center gap-3 rounded-xl border p-4 text-sm font-medium", channel === c ? "border-black" : "border-border hover:border-neutral-500")}
                >
                  <input type="radio" name="channel" className="size-4 accent-black" checked={channel === c} onChange={() => setChannel(c)} />
                  {operator(c)}
                </label>
              ))}
            </div>
            <p className={cn("text-sm", submitted && !channel ? "text-danger" : "text-muted-foreground")}>
              {submitted && !channel ? t("chooseOperator") : guessed ? t("guessed") : t("operatorHelp")}
            </p>
          </fieldset>
          <Button type="submit" size="lg" className="w-full sm:w-auto sm:self-start" disabled={busy}>
            {busy ? t("starting") : t("start", { amount: formatXaf(testAmount ?? totalXaf) })}
          </Button>
          <FormError message={error} />
          <p className="text-sm text-muted-foreground">{t("howItWorks")}</p>
        </form>
      )}
    </section>
  );
}
