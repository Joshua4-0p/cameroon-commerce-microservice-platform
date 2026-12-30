// The event consumer (store + dedupe + emails + pushes), the bell queries, preferences and the email sender, against
// the dev DB (CI: a Neon branch) and a fake EmailJS over real HTTP. Recipients are random ids; their rows are deleted.
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { DomainEvent } from "@repo/contracts";
import type { notification } from "@repo/proto";
import { PrismaService } from "@repo/service-kit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EmailJsChannel, EmailSender, MAX_EMAIL_ATTEMPTS } from "./email";
import { NotificationController } from "./notifications";
import type { StaffMember } from "./routing";

const [admin, adminNoMail, support, stock] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
const staff: StaffMember[] = [
  { id: admin, role: "ADMIN", locale: "fr", email: "owner@example.cm" },
  { id: adminNoMail, role: "ADMIN", locale: "en", email: "second@example.cm" },
  { id: support, role: "SUPPORT_AGENT", locale: "fr", email: "support@example.cm" },
  { id: stock, role: "INVENTORY_MANAGER", locale: "en", email: "stock@example.cm" },
];
const everyone = staff.map((s) => s.id);

// ---- fake EmailJS: records requests; `reply` decides the status ----
const requests: { to_email: string; subject: string; message: string }[] = [];
let reply = 200;
let server: Server;

const prisma = new PrismaService();
const sender = new EmailSender(prisma);
let kicks = 0;
sender.kick = () => void kicks++; // the test sends explicitly
const ctl = new NotificationController(prisma, {} as never, { list: async () => staff } as never, sender);
const pushes: notification.Push[] = [];
Object.assign(ctl, { consumer: { close: async () => undefined } }); // no RabbitMQ: handle() is called directly
ctl.subscribe().subscribe((p) => pushes.push(p));
ctl.webUrl = "https://shop.example.cm";

const ev = (e: Pick<DomainEvent, "type" | "data">) => ({ id: randomUUID(), v: 1, occurredAt: new Date().toISOString(), ...e }) as DomainEvent;
const paid = (orderId = randomUUID()) =>
  ev({ type: "payment.succeeded", data: { paymentId: randomUUID(), orderId, orderNumber: "CMD-00777", userId: "cust-1", channel: "ORANGE_MONEY", amountXaf: 9000, chargedXaf: 9000 } });
const emailsOf = (ids: string[]) => prisma.db.emailLog.findMany({ where: { notificationId: { in: ids } } });

beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      requests.push((JSON.parse(raw) as { template_params: (typeof requests)[number] }).template_params);
      res.writeHead(reply, { "content-type": "text/plain" }).end(reply === 200 ? "OK" : "The template ID is invalid");
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  sender.channel = new EmailJsChannel({ serviceId: "s", templateId: "t", publicKey: "pk", privateKey: "sk" }, `http://127.0.0.1:${(server.address() as AddressInfo).port}/send`);
  if (process.env.DATABASE_URL) await prisma.db.notificationPreference.create({ data: { userId: adminNoMail, emailOrders: true, emailPayments: false, emailStock: true } });
});

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  if (process.env.DATABASE_URL) {
    const ids = (await prisma.db.notification.findMany({ where: { recipientId: { in: everyone } }, select: { id: true } })).map((n) => n.id);
    await prisma.db.emailLog.deleteMany({ where: { notificationId: { in: ids } } });
    await prisma.db.notification.deleteMany({ where: { recipientId: { in: everyone } } });
    await prisma.db.notificationPreference.deleteMany({ where: { userId: { in: everyone } } });
  }
  await ctl.onModuleDestroy();
  await prisma.onModuleDestroy();
});

describe.skipIf(!process.env.DATABASE_URL)("notifications against the database", () => {
  it("an event stores one notification per routed recipient in their language, pushes each once, and a redelivery adds nothing", async () => {
    const e = paid();
    pushes.length = 0;
    await ctl.handle(e);
    const rows = await prisma.db.notification.findMany({ where: { recipientId: { in: everyone }, dedupeKey: `payment.succeeded:${(e.data as { paymentId: string }).paymentId}` } });
    expect(rows.map((r) => r.recipientId).sort()).toEqual([admin, adminNoMail, support].sort());
    expect(rows.find((r) => r.recipientId === adminNoMail)!.title).toBe("Payment received · CMD-00777");
    expect(rows.find((r) => r.recipientId === admin)!.title).toBe("Paiement reçu · CMD-00777");
    expect(rows[0].data).toMatchObject({ orderNumber: "CMD-00777", link: `/admin/orders/${(e.data as { orderId: string }).orderId}` });
    const admins = pushes.filter((p) => p.channel === "admin");
    expect(admins.map((p) => p.recipientId).sort()).toEqual([admin, adminNoMail, support].sort());
    expect(JSON.parse(admins[0].dataJson)).toMatchObject({ type: "PAYMENT_SUCCEEDED", id: expect.any(String) as string, createdAt: expect.any(String) as string });
    expect(pushes.filter((p) => p.channel === "me")).toEqual([
      { channel: "me", recipientId: "cust-1", event: "payment.succeeded", dataJson: expect.stringContaining('"orderNumber":"CMD-00777"') as string },
    ]);

    // Redelivered twice, once concurrently: no new row, no admin push.
    pushes.length = 0;
    await Promise.all([ctl.handle(e), ctl.handle({ ...e, id: randomUUID() })]);
    expect(await prisma.db.notification.count({ where: { recipientId: { in: everyone }, dedupeKey: rows[0].dedupeKey } })).toBe(3);
    expect(pushes.filter((p) => p.channel === "admin")).toEqual([]);
  });

  it("emails follow the preference, else the role default (admins: payments on; support: off), once per notification", async () => {
    const e = paid();
    kicks = 0;
    await ctl.handle(e);
    const ids = (await prisma.db.notification.findMany({ where: { dedupeKey: `payment.succeeded:${(e.data as { paymentId: string }).paymentId}` } })).map((n) => n.id);
    const mails = await emailsOf(ids);
    expect(mails.map((m) => m.to)).toEqual(["owner@example.cm"]); // adminNoMail turned payments off; support's default is off
    expect(mails[0]).toMatchObject({ status: "PENDING", subject: "Paiement reçu · CMD-00777" });
    expect(mails[0].html).toContain("https://shop.example.cm/admin/orders/");
    expect(kicks).toBe(1);
    await ctl.handle(e);
    expect(await emailsOf(ids)).toHaveLength(1);

    // Stock: adminNoMail kept stock on; the inventory manager's default is off.
    const low = ev({ type: "stock.out", data: { variantId: randomUUID(), productId: "b", isbn13: "9782070360024", title: "<b>Le Petit Prince</b>", stockOnHand: 0, stockReserved: 0, available: 0, lowStockThreshold: 3 } });
    await ctl.handle(low);
    const stockIds = (await prisma.db.notification.findMany({ where: { recipientId: { in: everyone }, type: "OUT_OF_STOCK" } })).map((n) => n.id);
    expect(stockIds).toHaveLength(3);
    expect((await emailsOf(stockIds)).map((m) => m.to).sort()).toEqual(["owner@example.cm", "second@example.cm"]);
    expect((await emailsOf(stockIds))[0].html).not.toContain("<b>Le Petit");
  });

  it("the email sender: sent once; a 5xx is retried later; a 4xx, or the last attempt, is FAILED", async () => {
    const e = paid();
    await ctl.handle(e);
    const [n] = await prisma.db.notification.findMany({ where: { recipientId: admin, dedupeKey: `payment.succeeded:${(e.data as { paymentId: string }).paymentId}` } });
    const [mail] = await emailsOf([n.id]);
    requests.length = 0;
    reply = 503;
    expect(await sender.sendDue([mail.id])).toBe(0);
    let row = await prisma.db.emailLog.findUniqueOrThrow({ where: { id: mail.id } });
    expect(row).toMatchObject({ status: "PENDING", attempts: 1, lastError: "EmailJS 503: The template ID is invalid" });
    expect(row.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 50_000);
    expect(await sender.sendDue([mail.id])).toBe(0); // not due yet
    reply = 200;
    await prisma.db.emailLog.update({ where: { id: mail.id }, data: { nextAttemptAt: new Date(Date.now() - 1000) } });
    expect(await sender.sendDue([mail.id])).toBe(1);
    row = await prisma.db.emailLog.findUniqueOrThrow({ where: { id: mail.id } });
    expect(row).toMatchObject({ status: "SENT", attempts: 2, lastError: null });
    expect(requests).toHaveLength(2);
    expect(requests[1]).toMatchObject({ to_email: "owner@example.cm", subject: "Paiement reçu · CMD-00777", message: expect.stringContaining("<div") as string });
    expect(await sender.sendDue([mail.id])).toBe(0); // never twice

    const other = await prisma.db.emailLog.create({ data: { notificationId: randomUUID(), to: "owner@example.cm", subject: "s", html: "h" } });
    const last = await prisma.db.emailLog.create({ data: { notificationId: randomUUID(), to: "owner@example.cm", subject: "s", html: "h", attempts: MAX_EMAIL_ATTEMPTS - 1 } });
    reply = 400;
    await sender.sendDue([other.id]);
    reply = 500;
    await sender.sendDue([last.id]);
    expect((await prisma.db.emailLog.findMany({ where: { id: { in: [other.id, last.id] } } })).map((m) => m.status)).toEqual(["FAILED", "FAILED"]);
    await prisma.db.emailLog.deleteMany({ where: { id: { in: [other.id, last.id] } } });
  });

  it("bell and centre: newest first with a cursor, filters, unread count, mark read (own only), mark all", async () => {
    const r = await ctl.listNotifications({ recipientId: admin, unreadOnly: false, types: [], limit: 2 });
    expect(r.items).toHaveLength(2);
    expect(r.nextCursor).toBe(r.items[1].id);
    expect(r.items[0].id > r.items[1].id).toBe(true);
    const next = await ctl.listNotifications({ recipientId: admin, unreadOnly: false, types: [], limit: 50, cursor: r.nextCursor });
    expect(next.items.every((i) => i.id < r.items[1].id)).toBe(true);
    expect(next.nextCursor).toBeUndefined();
    const total = r.items.length + next.items.length;
    expect(r.unread).toBe(total);
    const stockOnly = await ctl.listNotifications({ recipientId: admin, unreadOnly: false, types: ["OUT_OF_STOCK"], limit: 50 });
    expect(stockOnly.items.map((i) => i.type)).toEqual(["OUT_OF_STOCK"]);
    await expect(ctl.listNotifications({ recipientId: admin, unreadOnly: false, types: ["CHAT"], limit: 5 })).rejects.toThrow("unknown notification type");

    // Per-type counts (the centre's group tabs) add up to the list.
    const counts = (await ctl.countByType({ recipientId: admin, role: "" })).items;
    expect(counts.reduce((n, c) => n + c.total, 0)).toBe(total);
    expect(counts.reduce((n, c) => n + c.unread, 0)).toBe(total);
    expect(counts.find((c) => c.type === "OUT_OF_STOCK")).toEqual({ type: "OUT_OF_STOCK", unread: 1, total: 1 });

    // Someone else's id is ignored.
    const theirs = (await ctl.listNotifications({ recipientId: support, unreadOnly: true, types: [], limit: 1 })).items[0];
    expect(await ctl.markRead({ recipientId: admin, ids: [r.items[0].id, theirs.id], all: false })).toEqual({ unread: total - 1 });
    expect((await ctl.countUnread({ recipientId: support, role: "" })).unread).toBeGreaterThan(0);
    const unread = await ctl.listNotifications({ recipientId: admin, unreadOnly: true, types: [], limit: 50 });
    expect(unread.items.map((i) => i.id)).not.toContain(r.items[0].id);
    expect(await ctl.markRead({ recipientId: admin, ids: [], all: true })).toEqual({ unread: 0 });
    expect((await ctl.listNotifications({ recipientId: admin, unreadOnly: false, types: [], limit: 1 })).items[0].readAt).toBeTruthy();
    expect((await ctl.countByType({ recipientId: admin, role: "" })).items.every((c) => c.unread === 0 && c.total > 0)).toBe(true);
  });

  it("preferences: role defaults until saved; staff only", async () => {
    expect(await ctl.getPreferences({ recipientId: stock, role: "INVENTORY_MANAGER" })).toEqual({ recipientId: stock, role: "INVENTORY_MANAGER", emailOrders: false, emailPayments: false, emailStock: false });
    expect(await ctl.getPreferences({ recipientId: support, role: "ADMIN" })).toMatchObject({ emailPayments: true, emailStock: true, emailOrders: false });
    expect(await ctl.setPreferences({ recipientId: stock, role: "INVENTORY_MANAGER", emailOrders: false, emailPayments: false, emailStock: true })).toMatchObject({ emailStock: true });
    expect(await ctl.getPreferences({ recipientId: stock, role: "INVENTORY_MANAGER" })).toMatchObject({ emailStock: true });
    await expect(ctl.setPreferences({ recipientId: "c", role: "CUSTOMER", emailOrders: true, emailPayments: true, emailStock: true })).rejects.toThrow("Staff only");
  });
});
