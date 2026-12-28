import { describe, expect, it } from "vitest";
import {
  auditLink,
  auditName,
  auditSearch,
  bulkNext,
  canFulfil,
  setupDone,
  change,
  niceTicks,
  parseRange,
  customerSearch,
  parseCustomerFilters,
  daysBefore,
  NO_ORDER_FILTERS,
  orderActions,
  orderBadges,
  orderSearch,
  parseAuditFilters,
  parseOrderFilters,
  searchTarget,
  storeToday,
  viewTotal,
} from "./admin-orders";

describe("order filters <-> URL", () => {
  it("parses known values and drops malformed ones", () => {
    expect(parseOrderFilters({ view: "toShip", q: " 677 ", from: "2026-12-01", to: "2026-12-17", region: "Littoral" })).toEqual({
      view: "toShip",
      q: "677",
      from: "2026-12-01",
      to: "2026-12-17",
      region: "Littoral",
      customerId: "",
    });
    expect(parseOrderFilters({ view: "nope", from: "12/01/2026", q: ["a", "b"] })).toEqual(NO_ORDER_FILTERS);
  });
  it("swaps a reversed date range instead of sending a 400", () => {
    expect(parseOrderFilters({ from: "2026-12-17", to: "2026-12-01" })).toMatchObject({ from: "2026-12-01", to: "2026-12-17" });
  });
  it("round-trips without the defaults, and adds cursor/limit for the API", () => {
    const f = { ...NO_ORDER_FILTERS, view: "shipped" as const, q: "CMD-00123" };
    expect(orderSearch(f)).toBe("view=shipped&q=CMD-00123");
    expect(parseOrderFilters(Object.fromEntries(new URLSearchParams(orderSearch(f))))).toEqual(f);
    expect(orderSearch(NO_ORDER_FILTERS, { cursor: "c1", limit: 50 })).toBe("cursor=c1&limit=50");
  });
});

describe("tab totals from the per-status counts", () => {
  const counts = { PENDING_PAYMENT: 2, PAID: 3, PROCESSING: 1, SHIPPED: 4, CANCELLED: 1, EXPIRED: 5 };
  it("sums the tab's statuses; All sums everything", () => {
    expect(viewTotal(counts, "toShip")).toBe(4);
    expect(viewTotal(counts, "unpaid")).toBe(2);
    expect(viewTotal(counts, "delivered")).toBe(0);
    expect(viewTotal(counts, "all")).toBe(16);
  });
});

describe("badges (§11.6 meanings)", () => {
  it("payment and fulfilment per status", () => {
    expect(orderBadges({ status: "PENDING_PAYMENT" })).toEqual({ payment: "pending" });
    expect(orderBadges({ status: "PAID", paidAt: "x" })).toEqual({ payment: "paid", fulfilment: "unfulfilled" });
    expect(orderBadges({ status: "SHIPPED", paidAt: "x" })).toEqual({ payment: "paid", fulfilment: "shipped" });
    expect(orderBadges({ status: "DELIVERED", paidAt: "x" })).toEqual({ payment: "paid", fulfilment: "delivered" });
  });
  it("a cancelled order shows Paid only if it had been paid", () => {
    expect(orderBadges({ status: "CANCELLED", paidAt: "x" })).toEqual({ payment: "paid", fulfilment: "cancelled" });
    expect(orderBadges({ status: "CANCELLED" })).toEqual({ payment: undefined, fulfilment: "cancelled" });
  });
});

describe("status actions per role (fulfilment ADMIN + INVENTORY_MANAGER, cancel ADMIN)", () => {
  it("the next step is the primary action", () => {
    expect(orderActions("PAID", "ADMIN")).toEqual({ next: "PROCESSING", cancel: true });
    expect(orderActions("PROCESSING", "INVENTORY_MANAGER")).toEqual({ next: "SHIPPED", cancel: false });
    expect(orderActions("SHIPPED", "ADMIN")).toEqual({ next: "DELIVERED", cancel: false });
  });
  it("support agents only read", () => {
    for (const s of ["PENDING_PAYMENT", "PAID", "PROCESSING", "SHIPPED"] as const) expect(orderActions(s, "SUPPORT_AGENT")).toEqual({ next: undefined, cancel: false });
  });
  it("cancel only before shipping; nothing after delivery", () => {
    expect(orderActions("PENDING_PAYMENT", "ADMIN")).toEqual({ next: undefined, cancel: true });
    expect(orderActions("DELIVERED", "ADMIN")).toEqual({ next: undefined, cancel: false });
    expect(orderActions("CANCELLED", "ADMIN")).toEqual({ next: undefined, cancel: false });
    expect(orderActions("EXPIRED", "ADMIN")).toEqual({ next: undefined, cancel: false });
  });
});

describe("global search routing", () => {
  it("order numbers and phones go to Orders", () => {
    expect(searchTarget("CMD-00123", "INVENTORY_MANAGER")).toBe("/admin/orders?q=CMD-00123");
    expect(searchTarget("123", "ADMIN")).toBe("/admin/orders?q=123");
    expect(searchTarget("6 77 12 34 56", "SUPPORT_AGENT")).toBe("/admin/orders?q=6+77+12+34+56");
  });
  it("ISBNs and titles go to Inventory for book roles", () => {
    expect(searchTarget("978-2-07-036024-5", "ADMIN")).toBe("/admin/inventory?q=9782070360245");
    expect(searchTarget("Une vie de boy", "INVENTORY_MANAGER")).toBe("/admin/inventory?q=Une+vie+de+boy");
  });
  it("support agents search names in Customers", () => {
    expect(searchTarget("Ngono", "SUPPORT_AGENT")).toBe("/admin/customers?q=Ngono");
    expect(searchTarget("9782070360245", "SUPPORT_AGENT")).toBe("/admin/orders?q=9782070360245");
  });
});

describe("audit filters", () => {
  it("keeps only known entities and valid days", () => {
    expect(parseAuditFilters({ entity: "Order", entityId: "o1", from: "bad", actorId: "u1" })).toEqual({ actorId: "u1", entity: "Order", entityId: "o1", from: "", to: "" });
    expect(parseAuditFilters({ entity: "Secret" }).entity).toBe("");
    expect(auditSearch({ actorId: "", entity: "Order", entityId: "", from: "2026-12-01", to: "" }, "c")).toBe("entity=Order&from=2026-12-01&cursor=c");
  });
  it("links the entities that have a page", () => {
    expect(auditLink("Order", "o1")).toBe("/admin/orders/o1");
    expect(auditLink("Conversation", "c1")).toBe("/admin/support?c=c1");
    expect(auditLink("ProductVariant", "v1")).toBeUndefined();
    expect(auditLink("User", "u1")).toBe("/admin/staff");
    expect(auditLink("BulkImportJob", "j1")).toBe("/admin/imports");
  });
});

describe("store days", () => {
  it("today is Douala time (UTC+1)", () => {
    expect(storeToday(Date.parse("2026-12-16T23:30:00Z"))).toBe("2026-12-17");
    expect(daysBefore("2026-03-01", 1)).toBe("2026-02-28");
  });
});

describe("customer filters <-> URL", () => {
  it("parses and drops the defaults", () => {
    const f = parseCustomerFilters({ view: "buyers", sort: "recent", page: "2" });
    expect(f).toEqual({ view: "buyers", q: "", sort: "recent", page: 2 });
    expect(customerSearch(f, 50)).toBe("view=buyers&sort=recent&page=2&pageSize=50");
    expect(parseCustomerFilters({ view: "x", page: "-1", sort: "x" })).toEqual({ view: "all", q: "", sort: "spent", page: 1 });
  });
  it("sort only applies to Buyers without a search", () => {
    expect(customerSearch({ view: "buyers", q: "ngono", sort: "recent", page: 1 })).toBe("view=buyers&q=ngono");
    expect(customerSearch({ view: "all", q: "", sort: "recent", page: 1 })).toBe("");
  });
});

describe("dashboard helpers", () => {
  it("nice axis ticks cover the maximum with clean steps", () => {
    expect(niceTicks(0)).toEqual([0]);
    expect(niceTicks(23_500)).toEqual([0, 5_000, 10_000, 15_000, 20_000, 25_000]);
    expect(niceTicks(25_200)).toEqual([0, 10_000, 20_000, 30_000]);
    expect(niceTicks(10_000)).toEqual([0, 2_000, 4_000, 6_000, 8_000, 10_000]);
    expect(niceTicks(7)).toEqual([0, 2, 4, 6, 8]);
    expect(niceTicks(1)).toEqual([0, 1]);
  });
  it("change vs the previous period; nothing to compare when it was 0 or unknown", () => {
    expect(change(12_000, 10_000)).toBeCloseTo(0.2);
    expect(change(5, 10)).toBeCloseTo(-0.5);
    expect(change(5, 0)).toBeUndefined();
    expect(change(null, 0.5)).toBeUndefined();
  });
  it("range from the URL, default 30 days", () => {
    expect([parseRange("7"), parseRange("90"), parseRange("365"), parseRange(undefined)]).toEqual([7, 90, 30, 30]);
  });
});

describe("audit row names", () => {
  it("takes a readable name from after, then before; none for status-only rows", () => {
    expect(auditName({ before: null, after: { title: "L'Enfant noir" } })).toBe("L'Enfant noir");
    expect(auditName({ before: { fullName: "Awa" }, after: { email: "a@b.cm" } })).toBe("Awa");
    expect(auditName({ before: { status: "PAID" }, after: { status: "PROCESSING" } })).toBeUndefined();
    expect(auditName({ before: { number: "CMD-01042", status: "PAID" }, after: { number: "CMD-01042", status: "SHIPPED" } })).toBe("CMD-01042");
    expect(auditName({ before: null, after: null })).toBeUndefined();
  });
});

describe("orders bulk action (R3)", () => {
  it("offers the next step only when every selected order shares it", () => {
    expect(bulkNext(["PAID", "PAID"], "ADMIN")).toBe("PROCESSING");
    expect(bulkNext(["SHIPPED"], "INVENTORY_MANAGER")).toBe("DELIVERED");
    expect(bulkNext(["PAID", "PROCESSING"], "ADMIN")).toBeUndefined();
    expect(bulkNext(["DELIVERED"], "ADMIN")).toBeUndefined();
    expect(bulkNext([], "ADMIN")).toBeUndefined();
    expect(bulkNext(["PAID"], "SUPPORT_AGENT")).toBeUndefined();
  });
  it("only fulfilment roles get checkboxes", () => {
    expect([canFulfil("ADMIN"), canFulfil("INVENTORY_MANAGER"), canFulfil("SUPPORT_AGENT")]).toEqual([true, true, false]);
  });
});

describe("setup guide (R2)", () => {
  const empty = { books: 0, feeChanges: 0, orderCounts: {}, staff: [{ isActive: true }] };
  it("nothing done on a new shop", () => {
    expect(setupDone(empty)).toEqual({ book: false, delivery: false, payment: false, colleague: false });
  });
  it("each step from its data", () => {
    expect(
      setupDone({ books: 3, feeChanges: 1, orderCounts: { PENDING_PAYMENT: 2, DELIVERED: 1 }, staff: [{ isActive: true }, { isActive: true }] }),
    ).toEqual({ book: true, delivery: true, payment: true, colleague: true });
  });
  it("unpaid orders are no payment; a deactivated colleague does not count", () => {
    const d = setupDone({ ...empty, orderCounts: { PENDING_PAYMENT: 4, EXPIRED: 1, CANCELLED: 1 }, staff: [{ isActive: true }, { isActive: false }] });
    expect([d.payment, d.colleague]).toEqual([false, false]);
  });
});
