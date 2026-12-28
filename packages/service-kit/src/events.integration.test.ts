// Outbox relay + consumer against the dev DB (catalog."OutboxEvent", tagged rows, relay(only)) and the local RabbitMQ
// (a throwaway exchange and queues named after the tag, deleted afterwards).
import type { DomainEvent } from "@repo/contracts";
import { correlationId, withCorrelation } from "@repo/observability";
import { afterAll, describe, expect, it } from "vitest";
import { consumeEvents, OutboxRelay, PoisonMessage, Rabbit } from "./events";
import { PrismaService } from "./prisma";

const tag = `t${Math.random().toString(36).slice(2, 8)}`;
const queue = `test.${tag}`;
const rabbit = new Rabbit({ exchange: `test.events.${tag}`, queues: { [queue]: ["stock.#", "payment.succeeded"] }, retryDelayMs: 100 });
const prisma = new PrismaService();
const relay = new OutboxRelay(prisma, rabbit, "catalog");

const level = (n: number) => ({ variantId: `${tag}-v${n}`, productId: "p", isbn13: "9780000000000", title: `Livre ${n}`, stockOnHand: n, stockReserved: 0, available: n, lowStockThreshold: 5 });
const insert = async (n: number, createdAt = new Date(Date.now() - 1000 + n)) =>
  (await prisma.db.catalogOutboxEvent.create({ data: { type: n ? "stock.low" : "stock.out", aggregateId: `${tag}-v${n}`, payload: level(n), createdAt } })).id;
const until = async (ok: () => boolean, ms = 5000) => {
  for (const end = Date.now() + ms; !ok(); ) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 25));
  }
};
const depth = async (q: string) => (await rabbit.conn.queueDeclare({ queue: q, passive: true })).messageCount;

/** One consumer for the whole file; each test installs its handler. */
let handle: (e: DomainEvent, attempt: number) => Promise<void> = async () => {};
const seen: DomainEvent[] = [];
const attempts = new Map<string, number>();
const correlation = new Map<string, string | undefined>();
const consumer = consumeEvents(
  rabbit,
  queue,
  async (e) => {
    const n = (attempts.get(e.id) ?? 0) + 1;
    attempts.set(e.id, n);
    correlation.set(e.id, correlationId());
    seen.push(e);
    await handle(e, n);
  },
  { maxAttempts: 3 },
);

afterAll(async () => {
  await consumer.close();
  for (const q of [queue, `${queue}.retry`, `${queue}.dead`]) await rabbit.conn.queueDelete({ queue: q });
  await rabbit.conn.exchangeDelete({ exchange: `test.events.${tag}` });
  await rabbit.onApplicationShutdown();
  if (process.env.DATABASE_URL) await prisma.db.catalogOutboxEvent.deleteMany({ where: { aggregateId: { startsWith: tag } } });
  await prisma.onModuleDestroy();
});

describe.skipIf(!process.env.DATABASE_URL)("outbox relay and consumer (dev DB + local RabbitMQ)", () => {
  it("relays unpublished rows in order with the envelope, marks them sent, and never twice", async () => {
    seen.length = 0;
    handle = async () => {};
    const ids = [await insert(3), await insert(1), await insert(0)];
    expect(await relay.relay(ids)).toBe(3);
    await until(() => seen.length === 3);
    expect(seen.map((e) => e.id)).toEqual(ids);
    expect(seen[2]).toMatchObject({ id: ids[2], type: "stock.out", v: 1, data: level(0) });
    expect(typeof seen[0].occurredAt).toBe("string");
    const rows = await prisma.db.catalogOutboxEvent.findMany({ where: { id: { in: ids } } });
    expect(rows.every((r) => r.publishedAt)).toBe(true);
    expect(await relay.relay(ids)).toBe(0);
  });

  it("skips rows another relay holds (lease); a broker failure mid-batch keeps the rest for after the lease", async () => {
    const held = await insert(4);
    await prisma.db.catalogOutboxEvent.update({ where: { id: held }, data: { leaseUntil: new Date(Date.now() + 60_000) } });
    expect(await relay.relay([held])).toBe(0);
    await prisma.db.catalogOutboxEvent.update({ where: { id: held }, data: { leaseUntil: new Date(Date.now() - 1000) } });
    expect(await relay.relay([held])).toBe(1); // a crashed relay's lease ran out: claimed again

    const [a, b] = [await insert(2), await insert(3)];
    let calls = 0;
    const flaky = new OutboxRelay(prisma, { publish: async () => (++calls === 2 ? Promise.reject(new Error("broker down")) : undefined) }, "catalog");
    await expect(flaky.relay([a, b])).rejects.toThrow("broker down");
    const [ra, rb] = await Promise.all([a, b].map((id) => prisma.db.catalogOutboxEvent.findUniqueOrThrow({ where: { id } })));
    expect(ra.publishedAt).not.toBeNull();
    expect(rb.publishedAt).toBeNull();
    expect(await relay.relay([b])).toBe(0); // still leased
    await prisma.db.catalogOutboxEvent.update({ where: { id: b }, data: { leaseUntil: null } });
    expect(await relay.relay([b])).toBe(1);
  });

  it("R8: the row gets the writer's correlation id; the consumer runs under it (or the event id when the row has none)", async () => {
    handle = async () => {};
    const traced = await withCorrelation(`req-${tag}`, () => insert(5));
    const plain = await insert(6);
    expect((await prisma.db.catalogOutboxEvent.findUniqueOrThrow({ where: { id: traced } })).correlationId).toBe(`req-${tag}`);
    // awaited INSIDE the scope: a Prisma query is lazy and runs (reads the id) when awaited, as in a service handler
    await withCorrelation(`batch-${tag}`, async () => {
      await prisma.db.catalogOutboxEvent.createMany({ data: [{ type: "stock.low", aggregateId: `${tag}-many`, payload: level(7) }] });
    });
    expect((await prisma.db.catalogOutboxEvent.findFirstOrThrow({ where: { aggregateId: `${tag}-many` } })).correlationId).toBe(`batch-${tag}`);
    await relay.relay([traced, plain]);
    await until(() => correlation.has(traced) && correlation.has(plain));
    expect(correlation.get(traced)).toBe(`req-${tag}`);
    expect(correlation.get(plain)).toBe(plain);
  });

  it("prune deletes only rows published longer ago than the retention", async () => {
    const [old, recent, unsent] = [await insert(1), await insert(2), await insert(3)];
    await prisma.db.catalogOutboxEvent.update({ where: { id: old }, data: { publishedAt: new Date(Date.now() - 8 * 86_400_000) } });
    await prisma.db.catalogOutboxEvent.update({ where: { id: recent }, data: { publishedAt: new Date(Date.now() - 6 * 86_400_000) } });
    await prisma.db.catalogOutboxEvent.update({ where: { id: unsent }, data: { createdAt: new Date(Date.now() - 30 * 86_400_000), leaseUntil: new Date(Date.now() + 60_000) } });
    expect(await relay.prune(7)).toBeGreaterThanOrEqual(1);
    const left = await prisma.db.catalogOutboxEvent.findMany({ where: { id: { in: [old, recent, unsent] } }, select: { id: true } });
    expect(left.map((r) => r.id).sort()).toEqual([recent, unsent].sort());
    await prisma.db.catalogOutboxEvent.update({ where: { id: unsent }, data: { publishedAt: new Date() } }); // not left for a running relay
  });

  it("a failing handler gets the message again after the retry delay, and it is acked once it succeeds", async () => {
    seen.length = 0;
    handle = async (_e, n) => {
      if (n < 3) throw new Error(`boom ${n}`);
    };
    const id = await insert(2);
    await relay.relay([id]);
    await until(() => attempts.get(id) === 3);
    await new Promise((r) => setTimeout(r, 300));
    expect(attempts.get(id)).toBe(3);
    expect(await depth(`${queue}.dead`)).toBe(0);
    expect(await depth(queue)).toBe(0);
  });

  it("dead-letters after maxAttempts, at once for PoisonMessage, and an unparseable message", async () => {
    handle = async (e) => {
      if (e.type === "stock.out") throw new PoisonMessage("never");
      throw new Error("always");
    };
    const [failing, poison] = [await insert(2), await insert(0)];
    await relay.relay([failing, poison]);
    await until(() => attempts.get(failing) === 3 && attempts.get(poison) === 1);
    await rabbit.publisher.send({ exchange: "", routingKey: queue, contentType: "application/json" }, { id: "x", type: "stock.low", v: 1, occurredAt: "now", data: { variantId: 1 } });
    await rabbit.publisher.send({ exchange: "", routingKey: queue }, "not an event");
    await until(() => false, 600).catch(() => undefined);
    expect(attempts.get(failing)).toBe(3);
    expect(attempts.get(poison)).toBe(1);
    expect(await depth(`${queue}.dead`)).toBe(4);
    expect(await depth(queue)).toBe(0);
  });
});
