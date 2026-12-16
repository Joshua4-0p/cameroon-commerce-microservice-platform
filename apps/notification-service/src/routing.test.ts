import type { DomainEvent } from "@repo/contracts";
import { describe, expect, it } from "vitest";
import { emailDefaults, emailHtml, mePush, plan, type StaffMember } from "./routing";

const staff: StaffMember[] = [
  { id: "admin", role: "ADMIN", locale: "fr", email: "a@x.cm" },
  { id: "admin-en", role: "ADMIN", locale: "en" },
  { id: "support", role: "SUPPORT_AGENT", locale: "fr" },
  { id: "stock", role: "INVENTORY_MANAGER", locale: "en" },
];
const ev = (e: Pick<DomainEvent, "type" | "data">, occurredAt = "2026-12-16T10:00:00.000Z") => ({ id: "e1", v: 1, occurredAt, ...e }) as DomainEvent;
const ids = (e: DomainEvent) => plan(e, staff)?.recipients.map((r) => r.id);
const pay = { paymentId: "p1", orderId: "o1", orderNumber: "CMD-00042", userId: "cust", channel: "MTN_MOMO" as const, amountXaf: 13500, chargedXaf: 25 };
const level = { variantId: "v1", productId: "b1", isbn13: "9782070360024", title: "L'Étranger", stockOnHand: 3, stockReserved: 0, available: 3, lowStockThreshold: 5 };
const imp = { jobId: "j1", actorId: "stock", status: "DONE" as const, dryRun: false, totalRows: 10, failedRows: 1, createdRows: 6, updatedRows: 3 };

describe("routing by role", () => {
  it("orders and payments: admins and support; failures and refunds: admins; stock: admins and inventory; imports: their author", () => {
    expect(ids(ev({ type: "order.created", data: { orderId: "o1", number: "CMD-00042", userId: "cust", totalXaf: 13500, itemCount: 2 } }))).toEqual(["admin", "admin-en", "support"]);
    expect(ids(ev({ type: "payment.succeeded", data: pay }))).toEqual(["admin", "admin-en", "support"]);
    expect(ids(ev({ type: "payment.failed", data: { ...pay, status: "FAILED", reason: "Declined", needsRefund: false } }))).toEqual(["admin", "admin-en"]);
    expect(ids(ev({ type: "stock.low", data: level }))).toEqual(["admin", "admin-en", "stock"]);
    expect(ids(ev({ type: "import.completed", data: imp }))).toEqual(["stock"]);
  });

  it("nothing for status changes, dry-run imports, the work queue, or an import whose author left", () => {
    expect(plan(ev({ type: "order.status_changed", data: { orderId: "o1", number: "C", userId: "u", from: "PENDING_PAYMENT", to: "PAID" } }), staff)).toBeUndefined();
    expect(plan(ev({ type: "import.completed", data: { ...imp, dryRun: true } }), staff)).toBeUndefined();
    expect(plan(ev({ type: "catalog.bulk_import.requested", data: { jobId: "j" } }), staff)).toBeUndefined();
    expect(ids(ev({ type: "import.completed", data: { ...imp, actorId: "gone" } }))).toEqual([]);
  });

  it("money taken that cannot pay (wrong amount, or rejected by order-service) is one REFUND_NEEDED per payment, emailed as a payment", () => {
    const a = plan(ev({ type: "payment.failed", data: { ...pay, status: "FAILED", reason: "Campay collected 20 XAF", needsRefund: true } }), staff)!;
    const b = plan(ev({ type: "order.payment_rejected", data: { orderId: "o1", paymentId: "p1", userId: "cust", number: "CMD-00042", error: "ALREADY_PAID", reason: "paid by another" } }), staff)!;
    expect([a.type, b.type]).toEqual(["REFUND_NEEDED", "REFUND_NEEDED"]);
    expect(a.dedupeKey).toBe(b.dedupeKey);
    expect(a.topic).toBe("payments");
    expect(b.recipients.map((r) => r.id)).toEqual(["admin", "admin-en"]);
    expect(b.text("en").body).toContain("ALREADY_PAID: paid by another");
  });
});

describe("dedupe keys (at-least-once delivery, re-sent events)", () => {
  it("one per order / payment / job; stock: one per edition, level and day", () => {
    expect(plan(ev({ type: "payment.succeeded", data: pay }), staff)!.dedupeKey).toBe("payment.succeeded:p1");
    const low = (at: string) => plan(ev({ type: "stock.low", data: level }, at), staff)!.dedupeKey;
    expect(low("2026-12-16T08:00:00.000Z")).toBe(low("2026-12-16T22:00:00.000Z"));
    expect(low("2026-12-16T08:00:00.000Z")).not.toBe(low("2026-12-17T08:00:00.000Z"));
    expect(plan(ev({ type: "stock.out", data: level }), staff)!.dedupeKey).not.toBe(low("2026-12-16T10:00:00.000Z"));
    expect(plan(ev({ type: "import.completed", data: imp }), staff)!.dedupeKey).toBe("import.completed:j1");
  });
});

describe("texts FR/EN and links", () => {
  it("renders per locale with FCFA amounts and the test charge", () => {
    const p = plan(ev({ type: "payment.succeeded", data: pay }), staff)!;
    expect(p.text("fr")).toEqual({ title: "Paiement reçu · CMD-00042", body: "13\u202f500 FCFA par MTN MoMo (test : 25 FCFA débités)" });
    expect(p.text("en")).toEqual({ title: "Payment received · CMD-00042", body: "13,500 FCFA via MTN MoMo (test: 25 FCFA charged)" });
    expect(p.data.link).toBe("/admin/orders/o1");
    const s = plan(ev({ type: "stock.low", data: level }), staff)!;
    expect(s.text("fr").body).toBe("3 exemplaires disponibles (seuil 5) · ISBN 9782070360024");
    expect(s.data.link).toBe("/admin/inventory?q=9782070360024");
    expect(plan(ev({ type: "payment.failed", data: { ...pay, status: "EXPIRED", reason: "Not approved in time", needsRefund: false } }), staff)!.text("fr").body).toBe(
      "MTN MoMo : non approuvé à temps",
    );
  });

  it("email HTML escapes every value", () => {
    const html = emailHtml("fr", { title: "<script>x</script>", body: `"&'` }, "/admin/x?a=1&b=2", "https://shop.cm");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("&quot;&amp;&#39;");
    expect(html).toContain('href="https://shop.cm/admin/x?a=1&amp;b=2"');
  });

  it("email defaults: admins get payments and stock, nobody gets new orders, other roles nothing", () => {
    expect(emailDefaults("ADMIN")).toEqual({ orders: false, payments: true, stock: true });
    expect(emailDefaults("SUPPORT_AGENT")).toEqual({ orders: false, payments: false, stock: false });
  });
});

describe("/me pushes", () => {
  it("the customer's own order and payment updates (any attempt), without their user id; nothing else", () => {
    expect(mePush(ev({ type: "order.status_changed", data: { orderId: "o1", number: "CMD-1", userId: "cust", from: "EXPIRED", to: "PAID", paymentId: "p0", reason: "Payment confirmed" } }))).toEqual({
      recipientId: "cust",
      event: "order.status_changed",
      data: { orderId: "o1", number: "CMD-1", from: "EXPIRED", to: "PAID", paymentId: "p0" },
    });
    expect(mePush(ev({ type: "payment.failed", data: { ...pay, status: "EXPIRED", reason: "x", needsRefund: false } }))).toEqual({
      recipientId: "cust",
      event: "payment.failed",
      data: { paymentId: "p1", orderId: "o1", orderNumber: "CMD-00042", channel: "MTN_MOMO", status: "EXPIRED", needsRefund: false },
    });
    expect(mePush(ev({ type: "payment.succeeded", data: pay }))?.event).toBe("payment.succeeded");
    expect(mePush(ev({ type: "order.created", data: { orderId: "o1", number: "C", userId: "cust", totalXaf: 1, itemCount: 1 } }))).toBeUndefined();
    expect(mePush(ev({ type: "stock.low", data: level }))).toBeUndefined();
  });
});
