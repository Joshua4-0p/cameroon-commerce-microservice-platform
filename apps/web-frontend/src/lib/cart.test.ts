import type { CartLineView, CartView } from "@repo/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.fn();
vi.mock("./api", async (orig) => ({ ...(await orig<typeof import("./api")>()), api: (...a: unknown[]) => api(...a) }));

import { ApiRequestError } from "./api";
import { cartErrorKey, cartStore, idempotencyKeys, type NewCartLine, stockProblems, withQuantity } from "./cart";

const newLine = (id: string, price = 5000, available = 10): NewCartLine => ({
  variantId: id,
  productId: `p-${id}`,
  slug: `book-${id}`,
  title: `Book ${id}`,
  authors: ["A"],
  format: "PAPERBACK",
  language: "fr",
  isbn13: "9780000000000",
  unitPriceXaf: price,
  available,
});
const line = (id: string, quantity: number, extra: Partial<CartLineView> = {}): CartLineView => ({
  ...newLine(id),
  quantity,
  lineTotalXaf: 5000 * quantity,
  ...extra,
});
const cartOf = (...items: CartLineView[]): CartView => withQuantity({ items, subtotalXaf: 0, itemCount: 0 }, "none", 0);
const err = (status: number, body: Record<string, unknown>) =>
  new ApiRequestError(status, { statusCode: status, message: "", error: "FAILED_PRECONDITION", ...body });
/** A promise the test settles by hand, to look at the store while a request is in flight. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => ((resolve = res), (reject = rej)));
  return { promise, resolve, reject };
}

beforeEach(() => {
  api.mockReset();
  cartStore.reset();
});

describe("cart maths", () => {
  it("adds a new line, sets, removes at 0, caps at 20; unavailable lines stay out of the totals", () => {
    let c = withQuantity(cartOf(), "a", 2, newLine("a"));
    expect(c).toMatchObject({ subtotalXaf: 10_000, itemCount: 2 });
    c = withQuantity(c, "a", 25);
    expect(c.items[0]).toMatchObject({ quantity: 20, lineTotalXaf: 100_000 });
    c = withQuantity({ ...c, items: [...c.items, line("b", 1, { issue: "UNAVAILABLE" })] }, "a", 1);
    expect(c).toMatchObject({ subtotalXaf: 5000, itemCount: 1 });
    expect(withQuantity(c, "a", 0).items.map((l) => l.variantId)).toEqual(["b"]);
    expect(withQuantity(c, "zz", 3).items).toHaveLength(2); // unknown line without data: unchanged
  });
});

describe("cart store: optimistic changes", () => {
  it("add shows the line at once, then the server's cart (its price wins)", async () => {
    const server = deferred<CartView>();
    api.mockReturnValueOnce(server.promise);
    const done = cartStore.add(newLine("a"), 2);
    expect(cartStore.get().cart).toMatchObject({ itemCount: 2, subtotalXaf: 10_000 });
    await Promise.resolve();
    expect(api).toHaveBeenCalledWith("/cart/items", expect.objectContaining({ method: "POST", body: { variantId: "a", quantity: 2 }, guest: true }));
    server.resolve(cartOf(line("a", 2, { unitPriceXaf: 4500, lineTotalXaf: 9000 })));
    await done;
    expect(cartStore.get().cart.subtotalXaf).toBe(9000);
  });

  it("adding an edition already in the cart adds to its quantity", async () => {
    api.mockResolvedValueOnce(cartOf(line("a", 1)));
    await cartStore.load();
    const server = deferred<CartView>();
    api.mockReturnValueOnce(server.promise);
    const done = cartStore.add(newLine("a"), 2);
    expect(cartStore.get().cart.items[0].quantity).toBe(3);
    server.resolve(cartOf(line("a", 3)));
    await done;
  });

  it("a refused change is rolled back to the cart before it, and the error reaches the caller", async () => {
    api.mockResolvedValueOnce(cartOf(line("a", 1)));
    await cartStore.load();
    const before = cartStore.get().cart;
    api.mockRejectedValueOnce(err(409, { message: "This edition is out of stock" }));
    const p = cartStore.add(newLine("b"), 1);
    expect(cartStore.get().cart.itemCount).toBe(2); // optimistic
    await expect(p).rejects.toBeInstanceOf(ApiRequestError);
    expect(cartStore.get().cart).toBe(before);

    api.mockRejectedValueOnce(new TypeError("network"));
    await expect(cartStore.setQuantity("a", 4)).rejects.toThrow();
    expect(cartStore.get().cart.items[0].quantity).toBe(1);
  });

  it("changes go one at a time in click order (a guest's first add gets its cookie first); the newest answer is shown", async () => {
    const first = deferred<CartView>();
    const second = deferred<CartView>();
    api.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const a = cartStore.add(newLine("a"), 1);
    const b = cartStore.add(newLine("b"), 1);
    await Promise.resolve();
    expect(api).toHaveBeenCalledTimes(1); // b waits for a's answer
    first.resolve(cartOf(line("a", 1)));
    await a;
    expect(api).toHaveBeenCalledTimes(2);
    expect(api).toHaveBeenLastCalledWith("/cart/items", expect.objectContaining({ body: { variantId: "b", quantity: 1 } }));
    expect(cartStore.get().cart.itemCount).toBe(2); // a's answer does not hide b's optimistic line
    second.resolve(cartOf(line("a", 1), line("b", 1)));
    await b;
    expect(cartStore.get().cart.items.map((l) => l.variantId)).toEqual(["a", "b"]);
  });

  it("two refused changes in a row roll back to the server's cart, not to the first refused change", async () => {
    api.mockResolvedValueOnce(cartOf(line("a", 1)));
    await cartStore.load();
    const server = cartStore.get().cart;
    api.mockRejectedValueOnce(new TypeError("network")).mockRejectedValueOnce(new TypeError("network"));
    const p1 = cartStore.setQuantity("a", 2);
    const p2 = cartStore.setQuantity("a", 3);
    expect(cartStore.get().cart.items[0].quantity).toBe(3);
    await expect(p1).rejects.toThrow();
    await expect(p2).rejects.toThrow();
    expect(cartStore.get().cart).toBe(server);
  });

  it("a read (checkout opening) waits for a change still in flight, so it never shows the cart from before it", async () => {
    const add = deferred<CartView>();
    api.mockReturnValueOnce(add.promise).mockResolvedValueOnce(cartOf(line("a", 1)));
    const adding = cartStore.add(newLine("a"), 1);
    const loading = cartStore.load(true);
    await Promise.resolve();
    expect(api).toHaveBeenCalledTimes(1); // the GET is not sent yet
    add.resolve(cartOf(line("a", 1)));
    await Promise.all([adding, loading]);
    expect(api).toHaveBeenCalledTimes(2);
    expect(cartStore.get().cart.itemCount).toBe(1);
  });

  it("set quantity 0 removes the line (PUT with 0)", async () => {
    api.mockResolvedValueOnce(cartOf(line("a", 1), line("b", 1)));
    await cartStore.load();
    api.mockResolvedValueOnce(cartOf(line("b", 1)));
    const p = cartStore.setQuantity("a", 0);
    expect(cartStore.get().cart.items.map((l) => l.variantId)).toEqual(["b"]);
    await p;
    expect(api).toHaveBeenLastCalledWith("/cart/items/a", expect.objectContaining({ method: "PUT", body: { quantity: 0 } }));
  });

  it("a failed load offers a retry instead of a spinner (U5)", async () => {
    api.mockRejectedValueOnce(new TypeError("network"));
    await cartStore.load();
    expect(cartStore.get().status).toBe("error");
    api.mockResolvedValueOnce(cartOf(line("a", 1)));
    await cartStore.load();
    expect(cartStore.get()).toMatchObject({ status: "ready", cart: { itemCount: 1 } });
  });

  it("maps refusals to texts: full cart, gone edition, network", () => {
    expect(cartErrorKey(err(409, { error: "CART_FULL", max: 50, message: "A cart holds at most 50 different editions" }))).toBe("full");
    expect(cartErrorKey(err(409, { error: "EDITION_UNAVAILABLE", message: "This edition is no longer sold" }))).toBe("unavailable");
    expect(cartErrorKey(err(404, { message: "Edition not found" }))).toBe("unavailable");
    expect(cartErrorKey(new TypeError("fetch failed"))).toBe("network");
    expect(cartErrorKey(err(503, {}))).toBe("busy");
    expect(cartErrorKey(err(500, {}))).toBe("generic");
  });
});

describe("checkout: Idempotency-Key lifecycle", () => {
  it("same key on a retry or double click, a new key after an order or once the attempt changed", () => {
    let n = 0;
    const keys = idempotencyKeys(() => `key-${++n}`);
    const attempt = JSON.stringify([[["a", 1]], { addressId: "x" }]);
    expect(keys.get(attempt)).toBe("key-1");
    expect(keys.get(attempt)).toBe("key-1"); // retry after a network error
    expect(keys.get(JSON.stringify([[["a", 2]], { addressId: "x" }]))).toBe("key-2"); // cart changed
    expect(keys.get(JSON.stringify([[["a", 2]], { addressId: "y" }]))).toBe("key-3"); // address changed
    keys.done(); // order placed
    expect(keys.get(JSON.stringify([[["a", 2]], { addressId: "y" }]))).toBe("key-4");
  });

  it("default keys are random UUIDs (16–100 safe characters for the gateway)", () => {
    const k = idempotencyKeys().get("x");
    expect(k).toMatch(/^[A-Za-z0-9_-]{16,100}$/);
  });
});

describe("checkout: insufficient stock (409)", () => {
  it("lists the short lines with their cart line; other errors are not stock problems", () => {
    const lines = [line("a", 3), line("b", 1)];
    const e = err(409, {
      error: "INSUFFICIENT_STOCK",
      lines: [
        { variantId: "a", requested: 3, available: 1 },
        { variantId: "gone", requested: 1, available: 0 },
      ],
    });
    expect(stockProblems(e, lines)).toEqual([
      { variantId: "a", requested: 3, available: 1, line: lines[0] },
      { variantId: "gone", requested: 1, available: 0, line: undefined },
    ]);
    expect(stockProblems(err(409, { message: "Your cart is empty" }), lines)).toBeNull();
    expect(stockProblems(new TypeError("network"), lines)).toBeNull();
  });
});

describe("checkout: other refusals", () => {
  it("503 and ABORTED offer a retry (same key); too large, empty cart and address errors do not", async () => {
    const { checkoutError } = await import("./cart");
    expect(checkoutError(new ApiRequestError(503, { statusCode: 503, message: "Service unavailable, try again", error: "UNAVAILABLE" }))).toEqual({ key: "busy", retry: true });
    expect(checkoutError(err(409, { error: "ABORTED", message: "changed at the same time" }))).toEqual({ key: "busy", retry: true });
    expect(checkoutError(new TypeError("fetch failed"))).toEqual({ key: "network", retry: true });
    expect(checkoutError(err(409, { error: "ORDER_TOO_LARGE", message: "This order is too large: split it into several orders" }))).toEqual({ key: "tooLarge", retry: false });
    expect(checkoutError(err(409, { error: "CART_EMPTY", message: "Your cart is empty" }))).toEqual({ key: "emptyCart", retry: false });
    expect(checkoutError(err(409, { error: "TOO_MANY_PENDING_ORDERS", message: "Too many unpaid orders" }))).toEqual({ key: "tooManyPending", retry: false });
    expect(checkoutError(err(404, { message: "Address not found" })).key).toBe("addressGone");
    expect(cartErrorKey(err(409, { error: "ABORTED" }))).toBe("busy");
  });
});
