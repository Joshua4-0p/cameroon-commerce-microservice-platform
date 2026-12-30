// Removes what the Playwright E2E run created: customers named "E2E Playwright <timestamp>", their addresses, carts,
// chat conversations, orders (items, history, staff audit rows), their payments, their CustomerStats, the staff notifications
// about those orders and the orders' stock reservations. Outbox rows are left alone: once the relay published them they are history (other runs' rows share these variants), and unsent ones are true facts that
// will still be published (R2). A PAID order sold its copies (SALE movement, on-hand lowered): they are put back on hand and the movement removed.
//   pnpm --filter web-frontend e2e:cleanup        (needs packages/database built and the repo-root .env; see GUARD)
// Copies still reserved by an unpaid order are given back by the running services, not by this script: it ends the
// payment window (expiresAt = now) and waits for the sweepers (product-service, order-service) to release them,
// then deletes. Without the services running it stops before deleting anything.
//
// GUARD (C-I4): it deletes paid orders and payments of anyone named "E2E Playwright …". It runs only with
// E2E_CLEANUP_ALLOWED=1 set in the shell (or CI step) that starts it, never from a .env file (a dev .env must not
// authorise a production DATABASE_URL exported in that shell), and never when NODE_ENV=production.
//   E2E_CLEANUP_ALLOWED=1 pnpm --filter web-frontend e2e:cleanup        (PowerShell: $env:E2E_CLEANUP_ALLOWED=1; pnpm ...)
import { fileURLToPath } from "node:url";

const refuse = (why) => {
  console.error(`e2e-cleanup refused: ${why}`);
  process.exit(1);
};
if (process.env.E2E_CLEANUP_ALLOWED !== "1") refuse("set E2E_CLEANUP_ALLOWED=1 in this shell (dev and CI test databases only)");
if (process.env.NODE_ENV === "production") refuse("NODE_ENV=production");
const root = fileURLToPath(new URL("../../../.env", import.meta.url));
try {
  process.loadEnvFile(root);
} catch {
  // env injected
}
if (process.env.NODE_ENV === "production") refuse("NODE_ENV=production");
const { createPrismaClient } = await import("../dist/index.js");
const db = createPrismaClient();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  const users = await db.user.findMany({ where: { fullName: { startsWith: "E2E Playwright " }, role: "CUSTOMER" }, select: { id: true, phone: true } });
  const userIds = users.map((u) => u.id);
  const orders = await db.order.findMany({ where: { userId: { in: userIds } }, select: { id: true, number: true, createdAt: true } });
  const orderIds = orders.map((o) => o.id);
  console.log(`${users.length} E2E customer(s), ${orders.length} order(s): ${orders.map((o) => o.number).join(", ") || "-"}`);

  if (orderIds.length) {
    // End the payment window now; the sweepers (every 30 s) expire the orders and give the copies back.
    const now = new Date();
    await db.order.updateMany({ where: { id: { in: orderIds }, status: "PENDING_PAYMENT" }, data: { expiresAt: now } });
    await db.stockReservation.updateMany({ where: { orderId: { in: orderIds }, status: "ACTIVE" }, data: { expiresAt: now } });
    for (let i = 0; ; i++) {
      const active = await db.stockReservation.count({ where: { orderId: { in: orderIds }, status: "ACTIVE" } });
      const pending = await db.order.count({ where: { id: { in: orderIds }, status: "PENDING_PAYMENT" } });
      if (!active && !pending) break;
      if (i >= 18) {
        console.error(`${active} reservation(s) / ${pending} order(s) still open after 90 s: start product-service and order-service, then run this again.`);
        process.exit(1);
      }
      await sleep(5000);
    }
    // Copies sold to a test customer (paid through the fake Campay) go back on hand, and their SALE movements go; a paid
    // order cancelled by staff (Phase 9) already got them back (RETURN movement): that one is undone too, so the net is 0.
    // Read from the movements and done in one transaction with their deletion, so a re-run after a failure never adds twice.
    const sold = await db.stockMovement.findMany({ where: { refId: { in: orderIds }, reason: { in: ["SALE", "RETURN"] } }, select: { id: true, variantId: true, delta: true } });
    await db.$transaction([
      ...sold.map((m) => db.productVariant.update({ where: { id: m.variantId }, data: { stockOnHand: { increment: -m.delta } } })),
      db.stockMovement.deleteMany({ where: { id: { in: sold.map((m) => m.id) } } }),
    ]);
    // Staff notifications about these orders (new order, payment...) and their email rows (Phase 7).
    await db.$executeRaw`DELETE FROM notifications."EmailLog" WHERE "notificationId" IN (SELECT id FROM notifications."Notification" WHERE data->>'orderId' = ANY(${orderIds}::text[]))`;
    const notes = await db.$executeRaw`DELETE FROM notifications."Notification" WHERE data->>'orderId' = ANY(${orderIds}::text[])`;
    const pay = await db.payment.deleteMany({ where: { orderId: { in: orderIds } } });
    const res = await db.stockReservation.deleteMany({ where: { orderId: { in: orderIds } } });
    const audit = await db.ordersAuditLog.deleteMany({ where: { entity: "Order", entityId: { in: orderIds } } }); // staff status changes (Phase 9)
    const ord = await db.order.deleteMany({ where: { id: { in: orderIds } } }); // items and history cascade
    console.log(
      `deleted ${ord.count} order(s), ${pay.count} payment(s), ${notes} notification(s), ${res.count} reservation line(s) (${sold.length} sale/return movement(s) undone), ${audit.count} order audit row(s)`,
    );
  }
  // Live chat (Phase 8): their conversations (messages cascade), everyone's read pointers and the audit rows on them.
  const convIds = (await db.conversation.findMany({ where: { customerId: { in: userIds } }, select: { id: true } })).map((c) => c.id);
  if (convIds.length) {
    const reads = await db.conversationRead.deleteMany({ where: { conversationId: { in: convIds } } });
    const audit = await db.messagingAuditLog.deleteMany({ where: { entityId: { in: convIds } } });
    const convs = await db.conversation.deleteMany({ where: { id: { in: convIds } } });
    console.log(`deleted ${convs.count} conversation(s) with their messages, ${reads.count} read pointer(s), ${audit.count} chat audit row(s)`);
  }
  await db.customerStats.deleteMany({ where: { userId: { in: userIds } } }); // F33 stats of their paid orders
  const carts = await db.cart.deleteMany({ where: { userId: { in: userIds } } });
  const addresses = await db.address.deleteMany({ where: { userId: { in: userIds } } });
  const u = await db.user.deleteMany({ where: { id: { in: userIds } } }); // refresh tokens cascade
  console.log(`deleted ${carts.count} cart(s), ${addresses.count} address(es), ${u.count} customer(s)`);
} finally {
  await db.$disconnect();
}
