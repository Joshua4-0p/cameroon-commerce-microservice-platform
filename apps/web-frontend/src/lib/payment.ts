// Mobile Money payment of an order (Phase 6: S4, F05, F06, U5). zod-free and React-free; the screen is
// components/account/payment-step.tsx. REST contract: T6a hand-off (gateway payments.controller.ts).
import type { PaymentView } from "@repo/contracts";
import { guessChannel, IDEMPOTENCY_HEADER, type PaymentChannel } from "@repo/contracts/constants";
import { api, ApiRequestError } from "./api";
import { idempotencyKeys } from "./cart";

export const paymentApi = {
  /** 201: PENDING (waiting screen) or FAILED (Campay refused or did not answer). One Idempotency-Key per attempt. */
  initiate: (orderId: string, body: { channel: PaymentChannel; phone: string }, idempotencyKey: string) =>
    api<PaymentView>(`/me/orders/${encodeURIComponent(orderId)}/payments`, { method: "POST", body, headers: { [IDEMPOTENCY_HEADER]: idempotencyKey } }),
  get: (id: string) => api<PaymentView>(`/me/payments/${encodeURIComponent(id)}`),
  /** The order's latest attempt. */
  latest: (orderId: string) => api<PaymentView>(`/me/orders/${encodeURIComponent(orderId)}/payment`),
};

/** F06: the waiting screen asks for the status this often while the /me socket is down (Phase 7 push otherwise). */
export const POLL_MS = 3000;
/** While /me is connected, pushes bring the news: the screen still asks now and then, in case one is lost. */
export const PUSHED_POLL_MS = 15_000;

/**
 * Which screen a payment shows (U5). `form`: no attempt yet. A refund flag wins over everything (money was taken but
 * cannot pay this order); success only once the ORDER is paid (SUCCESSFUL comes a moment before it: "confirming").
 */
export type PaymentScreen = "form" | "waiting" | "confirming" | "success" | "refund" | "failed" | "expired";
export function paymentScreen(p: Pick<PaymentView, "status" | "orderPaid" | "needsRefund"> | null): PaymentScreen {
  if (!p) return "form";
  if (p.needsRefund) return "refund";
  switch (p.status) {
    case "PENDING":
      return "waiting";
    case "SUCCESSFUL":
      return p.orderPaid ? "success" : "confirming";
    case "FAILED":
      return "failed";
    case "EXPIRED":
      return "expired";
  }
}
/**
 * How often the screen asks for the status, or null. An EXPIRED attempt is still re-checked with Campay for 15 min (a
 * late approval, e.g. by the USSD code, still pays the order), so the expired screen keeps asking, more slowly.
 */
export const pollEvery = (s: PaymentScreen) => (s === "waiting" || s === "confirming" ? POLL_MS : s === "expired" ? 15_000 : null);
/** payment-service re-checks an EXPIRED payment with Campay this long after its expiresAt (LATE_SECONDS). */
export const LATE_CHECK_MS = 15 * 60_000;
/**
 * Delay before the next status request, or null to stop. After `errors` failed requests in a row it backs off (doubling,
 * up to 30 s). The expired screen stops when the backend stops re-checking (expiresAt + 15 min): nothing can change then.
 * `pushed`: the /me socket is connected, so polling is only the fallback (every 15 s, 30 s once expired).
 */
export function nextPoll(s: PaymentScreen, expiresAt: string, now: number, errors = 0, pushed = false): number | null {
  const every = pollEvery(s);
  if (!every || (s === "expired" && now >= Date.parse(expiresAt) + LATE_CHECK_MS)) return null;
  return Math.min((pushed ? Math.max(every * 2, PUSHED_POLL_MS) : every) * 2 ** errors, 30_000);
}

/**
 * A pushed payment event's attempt, fetched again: what the screen shows next. The shown attempt takes its new state; an
 * OTHER attempt of this order only when it succeeded (an older, expired one approved late pays the order: T6b-review m4),
 * never a stale failure.
 */
export const pushedPayment = <P extends Pick<PaymentView, "id" | "status">>(shown: P | null, fetched: P): P | null =>
  !shown || fetched.id === shown.id || fetched.status === "SUCCESSFUL" ? fetched : shown;
/**
 * Server time minus this device's time. A phone with a wrong clock (set by hand, wrong time zone) would show a wrong
 * countdown; the page's render time corrects it. Under 1 min it is page-load latency, not a wrong clock: 0.
 * ponytail: ±latency once applied; read the gateway's Date header (needs Access-Control-Expose-Headers) if that matters.
 */
export const clockSkew = (serverNow: number, deviceNow: number) => (Math.abs(serverNow - deviceNow) < 60_000 ? 0 : serverNow - deviceNow);
/** A new attempt can start (the order is still payable: the page shows this step only then). */
export const canStart = (p: Pick<PaymentView, "status"> | null) => !p || p.status === "FAILED" || p.status === "EXPIRED";

/** F05: a new phone number pre-selects its operator; a number with no known prefix keeps the customer's choice. */
export const channelFor = (digits: string, current: PaymentChannel | null) => guessChannel(digits) ?? current;

/** "4:05" until `expiresAt`; null once it has passed (the poll then brings the final status). */
export function remaining(expiresAt: string, now: number): string | null {
  const s = Math.ceil((Date.parse(expiresAt) - now) / 1000);
  return s > 0 ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}` : null;
}

/**
 * What to do when POST …/payments fails. `retry`: send the same attempt again (same Idempotency-Key, never charged
 * twice). `resume`: an attempt already waits, show it. `reload`: the order changed (paid, expired, not found): re-read
 * the page. `latest`: a payment succeeded and the order is being updated: show the order's latest payment.
 */
export type StartError =
  | { do: "retry"; key: "network" | "busy" | "tooMany" }
  | { do: "resume"; paymentId: string }
  | { do: "reload" }
  | { do: "latest" }
  | { do: "show"; key: "phone" | "generic" };
export function startError(e: unknown): StartError {
  if (!(e instanceof ApiRequestError)) return { do: "retry", key: "network" };
  const b = e.body as unknown as { error?: string; paymentId?: string };
  if (e.status === 429) return { do: "retry", key: "tooMany" }; // 6 starts per 5 min (T10a): wait, then the same key
  if (e.status === 503 || e.status === 504) return { do: "retry", key: "busy" };
  if (e.status === 409 && b.error === "PAYMENT_PENDING" && b.paymentId) return { do: "resume", paymentId: b.paymentId };
  if (e.status === 409 && b.error === "ALREADY_PAID") return { do: "latest" };
  if (e.status === 409 || e.status === 404) return { do: "reload" };
  if (e.status === 400) return { do: "show", key: "phone" };
  return { do: "show", key: "generic" };
}

/**
 * Starts payment attempts for one order. One Idempotency-Key per attempt (number + operator): sending the same attempt
 * again after a network error or a 503 reuses it (Campay is never asked twice); any answer ends the attempt, so the next
 * "Pay" (after FAILED or EXPIRED, or with another number or operator) is a new one.
 */
export function paymentStarter(orderId: string, newKey?: () => string) {
  const keys = idempotencyKeys(newKey);
  return async (channel: PaymentChannel, phone: string): Promise<{ payment: PaymentView } | { error: StartError }> => {
    const key = keys.get(`${channel}:${phone}`);
    try {
      const payment = await paymentApi.initiate(orderId, { channel, phone }, key);
      keys.done();
      return { payment };
    } catch (e) {
      const error = startError(e);
      if (error.do !== "retry") keys.done();
      return { error };
    }
  };
}

/**
 * Staff view of a failed or expired attempt: the payment service stores Campay's own text (English, e.g. "TESTING")
 * or one of its fixed reasons. Known ones map to a localised message (adminOrders.failure.*); the raw text is shown
 * beside it, muted, for support with Campay.
 */
export function failureKey(reason: string): "expired" | "unavailable" | "amount" | "phone" | "declined" | "other" {
  if (/not approved in time/i.test(reason)) return "expired";
  if (/provider unavailable/i.test(reason)) return "unavailable";
  if (/amount mismatch/i.test(reason)) return "amount";
  if (/phone/i.test(reason)) return "phone";
  if (/declin|reject|cancel/i.test(reason)) return "declined";
  return "other";
}
