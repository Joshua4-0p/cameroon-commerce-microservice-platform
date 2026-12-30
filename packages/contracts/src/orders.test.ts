import { describe, expect, it } from "vitest";
import { canTransition, CART_MAX_QUANTITY, ORDER_STATUSES, ORDER_TRANSITIONS, type OrderStatus } from "./constants";
import { addCartItemSchema, checkoutSchema, idempotencyKeySchema, setCartItemSchema } from "./orders";

describe("order status machine (G2)", () => {
  // The complete table: every (from, to) pair not listed here is refused.
  const allowed: [OrderStatus, OrderStatus][] = [
    ["PENDING_PAYMENT", "PAID"],
    ["PENDING_PAYMENT", "CANCELLED"],
    ["PENDING_PAYMENT", "EXPIRED"],
    ["EXPIRED", "PAID"],
    ["PAID", "PROCESSING"],
    ["PAID", "CANCELLED"],
    ["PAID", "REFUNDED"],
    ["PROCESSING", "SHIPPED"],
    ["PROCESSING", "CANCELLED"],
    ["PROCESSING", "REFUNDED"],
    ["SHIPPED", "DELIVERED"],
    ["DELIVERED", "REFUNDED"],
    ["CANCELLED", "REFUNDED"],
  ];
  it("allows exactly the listed transitions (all 64 pairs checked)", () => {
    const key = (a: string, b: string) => `${a}>${b}`;
    const ok = new Set(allowed.map(([a, b]) => key(a, b)));
    for (const from of ORDER_STATUSES) for (const to of ORDER_STATUSES) expect(canTransition(from, to), key(from, to)).toBe(ok.has(key(from, to)));
  });
  it("never stays in place, REFUNDED is final, nothing goes back to PENDING_PAYMENT", () => {
    for (const s of ORDER_STATUSES) expect(canTransition(s, s)).toBe(false);
    expect(ORDER_TRANSITIONS.REFUNDED).toEqual([]);
    for (const s of ORDER_STATUSES) expect(canTransition(s, "PENDING_PAYMENT")).toBe(false);
  });
});

describe("cart and checkout payloads", () => {
  it("add: quantity defaults to 1, bounded 1..CART_MAX_QUANTITY; a client price is dropped", () => {
    expect(addCartItemSchema.parse({ variantId: "v1", unitPriceXaf: 1 })).toEqual({ variantId: "v1", quantity: 1 });
    expect(addCartItemSchema.safeParse({ variantId: "v1", quantity: 0 }).success).toBe(false);
    expect(addCartItemSchema.safeParse({ variantId: "v1", quantity: CART_MAX_QUANTITY + 1 }).success).toBe(false);
    expect(addCartItemSchema.safeParse({ variantId: "v1", quantity: 1.5 }).success).toBe(false);
    expect(addCartItemSchema.safeParse({ variantId: " ", quantity: 1 }).success).toBe(false);
  });
  it("set: 0 removes, the cap is enforced", () => {
    expect(setCartItemSchema.parse({ quantity: 0 })).toEqual({ quantity: 0 });
    expect(setCartItemSchema.safeParse({ quantity: -1 }).success).toBe(false);
    expect(setCartItemSchema.safeParse({ quantity: CART_MAX_QUANTITY + 1 }).success).toBe(false);
  });
  it("checkout: exactly one of addressId / address", () => {
    const address = {
      recipientName: "Awa Ngono",
      recipientPhone: "699887766",
      regionId: "r",
      divisionId: "d",
      cityId: "c",
      quarterText: "Akwa",
      landmark: "Face à la pharmacie",
    };
    expect(checkoutSchema.safeParse({ addressId: "a1" }).success).toBe(true);
    expect(checkoutSchema.parse({ address }).address?.recipientPhone).toBe("+237699887766");
    expect(checkoutSchema.safeParse({}).success).toBe(false);
    expect(checkoutSchema.safeParse({ addressId: "a1", address }).success).toBe(false);
    expect(checkoutSchema.safeParse({ address: { ...address, landmark: "" } }).success).toBe(false);
  });
  it("idempotency key: a UUID passes; short or odd keys do not", () => {
    expect(idempotencyKeySchema.safeParse("0f8a7c1e-3b7d-4c2a-9e61-1d2f3a4b5c6d").success).toBe(true);
    expect(idempotencyKeySchema.safeParse("abc").success).toBe(false);
    expect(idempotencyKeySchema.safeParse("x".repeat(101)).success).toBe(false);
    expect(idempotencyKeySchema.safeParse("0f8a7c1e 3b7d 4c2a 9e61").success).toBe(false);
  });
});
