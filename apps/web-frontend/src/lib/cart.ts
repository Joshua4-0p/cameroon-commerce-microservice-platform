// zod-free and React-free (server pages import the paths): the header loads it on every shop page (U1). All Phase 5
// REST calls live here; the React hook is in use-cart.ts.
import type { CartLineView, CartView, CheckoutInput, InsufficientStockError, OrderView } from "@repo/contracts";
import { CART_MAX_QUANTITY, IDEMPOTENCY_HEADER } from "@repo/contracts/constants";
import { api, ApiRequestError } from "./api";

export const EMPTY_CART: CartView = { items: [], subtotalXaf: 0, itemCount: 0 };

// ---- Gateway calls (T5a: cart works signed out through the gateway's httpOnly guest cookie) ----

export const cartApi = {
  get: () => api<CartView>("/cart", { guest: true }),
  add: (variantId: string, quantity: number) => api<CartView>("/cart/items", { method: "POST", body: { variantId, quantity }, guest: true }),
  /** 0 removes the line. */
  set: (variantId: string, quantity: number) =>
    api<CartView>(`/cart/items/${encodeURIComponent(variantId)}`, { method: "PUT", body: { quantity }, guest: true }),
};

/** POST /checkout (signed in). The same key returns the same order (a retry never places a second one). */
export const placeOrder = (body: CheckoutInput, idempotencyKey: string) =>
  api<OrderView>("/checkout", { method: "POST", body, headers: { [IDEMPOTENCY_HEADER]: idempotencyKey } });

/** GET (server side, cookies forwarded): `?page=&pageSize=` for the list, `/<id>` for one order. */
export const MY_ORDERS_PATH = "/me/orders";

// ---- Pure cart maths (the optimistic view; the server's answer replaces it) ----

/** What a new line needs before the server prices it. */
export type NewCartLine = Omit<CartLineView, "quantity" | "lineTotalXaf">;

const counted = (l: CartLineView) => l.issue !== "UNAVAILABLE";

/** The cart with one line set to `quantity` (0 removes it; capped like the server). A missing line is added from `line`. */
export function withQuantity(cart: CartView, variantId: string, quantity: number, line?: NewCartLine): CartView {
  const q = Math.max(0, Math.min(CART_MAX_QUANTITY, quantity));
  const has = cart.items.some((l) => l.variantId === variantId);
  const set = (l: Omit<CartLineView, "lineTotalXaf">): CartLineView => ({ ...l, quantity: q, lineTotalXaf: l.unitPriceXaf * q });
  const items = has
    ? cart.items.flatMap((l) => (l.variantId !== variantId ? [l] : q === 0 ? [] : [set(l)]))
    : line && q > 0
      ? [...cart.items, set({ ...line, quantity: q })]
      : cart.items;
  const live = items.filter(counted);
  return { items, subtotalXaf: live.reduce((n, l) => n + l.lineTotalXaf, 0), itemCount: live.reduce((n, l) => n + l.quantity, 0) };
}

/** A line the customer must fix before checkout: no longer sold, none left, or more than what is left. */
export const blocking = (l: CartLineView) => !!l.issue;

// ---- Cart store: one per tab, shared by the header count, the drawer, the cart page and checkout ----

export interface CartState {
  cart: CartView;
  status: "idle" | "loading" | "ready" | "error";
  /** The drawer (§11.4) is open. */
  open: boolean;
}

let state: CartState = { cart: EMPTY_CART, status: "idle", open: false };
const listeners = new Set<() => void>();
const update = (patch: Partial<CartState>) => {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
};
/** Bumped by every call: only the newest call's answer is shown. */
let version = 0;
/**
 * Cart calls (reads and writes) go one at a time, in click order. The server applies them in that order and the
 * answers come back in that order; a read never shows the cart from before a change sent earlier; and a guest's first
 * write gets its cart cookie before the next one leaves (two first writes at once would make two carts, T5a).
 */
let queue: Promise<unknown> = Promise.resolve();
/** The last cart the server sent: what a refused change rolls back to (older optimistic changes may have failed too). */
let confirmed: CartView = EMPTY_CART;

function send(call: () => Promise<CartView>) {
  const v = ++version;
  const done = queue.then(call).then((cart) => (confirmed = cart));
  queue = done.catch(() => undefined);
  return { v, done };
}

/** Optimistic change: show `next` now, then the server's cart; on failure show the server's last cart and rethrow. */
async function mutate(next: CartView, call: () => Promise<CartView>): Promise<CartView> {
  const { v, done } = send(call);
  update({ cart: next, status: "ready" });
  try {
    const cart = await done;
    if (v === version) update({ cart }); // a newer call is queued: its answer wins
    return cart;
  } catch (e) {
    if (v === version) update({ cart: confirmed });
    throw e;
  }
}

export const cartStore = {
  get: () => state,
  subscribe(l: () => void) {
    listeners.add(l);
    return () => void listeners.delete(l);
  },
  /** Reads the server's cart (once per tab unless `force`). Never throws: status "error" offers a retry. */
  async load(force = false) {
    if (!force && state.status !== "idle" && state.status !== "error") return;
    update({ status: state.status === "ready" ? "ready" : "loading" });
    const { v, done } = send(cartApi.get);
    try {
      const cart = await done;
      if (v === version) update({ cart, status: "ready" });
    } catch {
      if (v === version) update({ status: state.status === "ready" ? "ready" : "error" });
    }
  },
  add: (line: NewCartLine, quantity = 1) =>
    mutate(withQuantity(state.cart, line.variantId, (state.cart.items.find((l) => l.variantId === line.variantId)?.quantity ?? 0) + quantity, line), () =>
      cartApi.add(line.variantId, quantity),
    ),
  setQuantity: (variantId: string, quantity: number) => mutate(withQuantity(state.cart, variantId, quantity), () => cartApi.set(variantId, quantity)),
  setOpen: (open: boolean) => update({ open }),
  /** Tests only. */
  reset() {
    version = 0;
    queue = Promise.resolve();
    confirmed = EMPTY_CART;
    state = { cart: EMPTY_CART, status: "idle", open: false };
  },
};

/** Text key (`cart.errors.*`) for a failed cart change. */
export function cartErrorKey(e: unknown): "network" | "full" | "unavailable" | "busy" | "generic" {
  if (!(e instanceof ApiRequestError)) return "network";
  if (e.body.error === "ABORTED" || e.status === 503 || e.status === 504) return "busy"; // changed at the same time / service down: try again
  if (e.body.error === "CART_FULL") return "full";
  if (e.status === 404 || e.status === 409) return "unavailable";
  return "generic";
}

// ---- Checkout helpers ----

/**
 * Idempotency-Key per checkout attempt: the same key while the attempt is unchanged (a retry or a double click
 * returns the same order), a new one once the order was placed (`done`) or the attempt changed (cart or address).
 */
export function idempotencyKeys(newKey: () => string = () => crypto.randomUUID()) {
  let key: string | null = null;
  let attempt = "";
  return {
    get(signature: string) {
      if (!key || signature !== attempt) {
        key = newKey();
        attempt = signature;
      }
      return key;
    },
    done() {
      key = null;
    },
  };
}

export interface StockProblem {
  variantId: string;
  line?: CartLineView;
  requested: number;
  available: number;
}

/**
 * What to say when POST /checkout fails for another reason than short stock (`checkout.errors.*`). `retry`: sending
 * the same attempt again (same Idempotency-Key) is safe and may work — a retry never places a second order.
 */
export function checkoutError(e: unknown): { key: "network" | "busy" | "tooLarge" | "tooManyPending" | "emptyCart" | "addressGone" | "address" | "generic"; retry: boolean } {
  if (!(e instanceof ApiRequestError)) return { key: "network", retry: true };
  if (e.status === 503 || e.status === 504 || e.body.error === "ABORTED") return { key: "busy", retry: true };
  if (e.body.error === "ORDER_TOO_LARGE") return { key: "tooLarge", retry: false };
  if (e.body.error === "CART_EMPTY") return { key: "emptyCart", retry: false };
  if (e.body.error === "TOO_MANY_PENDING_ORDERS") return { key: "tooManyPending", retry: false };
  if (e.status === 404) return { key: "addressGone", retry: false };
  if (e.status === 400) return { key: "address", retry: false };
  return { key: "generic", retry: true };
}

/** The lines a 409 INSUFFICIENT_STOCK names, with the cart line each one is (null for any other error). */
export function stockProblems(e: unknown, lines: readonly CartLineView[]): StockProblem[] | null {
  if (!(e instanceof ApiRequestError) || e.status !== 409 || e.body.error !== "INSUFFICIENT_STOCK") return null;
  const body = e.body as unknown as InsufficientStockError;
  return (body.lines ?? []).map((p) => ({ ...p, line: lines.find((l) => l.variantId === p.variantId) }));
}
