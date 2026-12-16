import { describe, expect, it } from "vitest";
import { EVENT_TYPES, outboxEvent, parseEvent } from "./events";
import { listNotificationsQuerySchema, markReadSchema } from "./notifications";

const paid = { paymentId: "p1", orderId: "o1", orderNumber: "CMD-00001", userId: "u1", channel: "MTN_MOMO", amountXaf: 8000, chargedXaf: 25 };
const envelope = (more: object = {}) => ({ id: "e1", type: "payment.succeeded", v: 1, occurredAt: "2026-12-16T10:00:00.000Z", data: paid, ...more });

describe("events", () => {
  it("parses a valid v1 event into a typed one", () => {
    const r = parseEvent(envelope());
    expect(r).toEqual({ event: envelope() });
  });

  it("refuses an unknown type, another version, missing or mistyped data", () => {
    expect(parseEvent(envelope({ type: "order.deleted" }))).toHaveProperty("error");
    expect(parseEvent(envelope({ v: 2 }))).toHaveProperty("error");
    expect(parseEvent(envelope({ data: { ...paid, amountXaf: "8000" } }))).toMatchObject({ error: expect.stringContaining("payment.succeeded: amountXaf") as string });
    expect(parseEvent(envelope({ data: { ...paid, channel: "PAYPAL" } }))).toHaveProperty("error");
    expect(parseEvent("not json")).toHaveProperty("error");
    expect(parseEvent(null)).toHaveProperty("error");
  });

  it("outboxEvent: routing key = type, payload = data without undefined keys", () => {
    const row = outboxEvent("order.status_changed", "o1", { orderId: "o1", number: "CMD-1", userId: "u1", from: "PENDING_PAYMENT", to: "EXPIRED", paymentId: undefined });
    expect(row).toEqual({ type: "order.status_changed", aggregateId: "o1", payload: { orderId: "o1", number: "CMD-1", userId: "u1", from: "PENDING_PAYMENT", to: "EXPIRED" } });
    expect(parseEvent({ id: "x", type: row.type, v: 1, occurredAt: "now", data: row.payload })).toHaveProperty("event");
  });

  it("covers the plan's events and the import work queue", () => {
    expect(EVENT_TYPES).toEqual(expect.arrayContaining(["order.created", "order.status_changed", "payment.succeeded", "payment.failed", "stock.low", "stock.out", "import.completed", "catalog.bulk_import.requested"]));
  });
});

describe("notification REST schemas", () => {
  it("list query: defaults, unread flag, group, cursor, limit bounds", () => {
    expect(listNotificationsQuerySchema.parse({})).toEqual({ unread: false, limit: 20 });
    expect(listNotificationsQuerySchema.parse({ unread: "1", group: "stock", limit: "5" })).toEqual({ unread: true, group: "stock", limit: 5 });
    expect(listNotificationsQuerySchema.safeParse({ group: "chat" }).success).toBe(false);
    expect(listNotificationsQuerySchema.safeParse({ limit: "500" }).success).toBe(false);
    expect(listNotificationsQuerySchema.safeParse({ cursor: "x' OR 1=1" }).success).toBe(false);
  });

  it("mark read: ids or all, nothing else", () => {
    expect(markReadSchema.parse({ all: true })).toEqual({ all: true });
    expect(markReadSchema.safeParse({ ids: ["019b2a4e-0000-7000-8000-000000000000"] }).success).toBe(true);
    expect(markReadSchema.safeParse({ ids: [] }).success).toBe(false);
    expect(markReadSchema.safeParse({ all: false }).success).toBe(false);
    expect(markReadSchema.safeParse({}).success).toBe(false);
  });
});
