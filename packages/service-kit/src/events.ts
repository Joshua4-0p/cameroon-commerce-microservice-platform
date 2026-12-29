// RabbitMQ plumbing shared by every service (R2): one connection per process, the transactional-outbox relay, and the
// event consumer with retries and a dead-letter queue. Delivery is at-least-once end to end, so every handler must be
// idempotent (unique keys in the database, "already done" checks).
import { Injectable, Logger, Optional, type OnApplicationBootstrap, type OnApplicationShutdown, type OnModuleDestroy, type Provider } from "@nestjs/common";
import { type DomainEvent, EVENT_VERSION, EVENTS_EXCHANGE, parseEvent } from "@repo/contracts";
import { Prisma } from "@repo/database";
import { CORRELATION_HEADER, logger, withCorrelation } from "@repo/observability";
import { type AsyncMessage, Connection, type Consumer, type Publisher } from "rabbitmq-client";

export type { Consumer };
import { PrismaService } from "./prisma";
import { healthDeps } from "./health-deps";

/**
 * Every durable queue and the routing keys bound to it (topic patterns). Publishers declare all of them too, so an event
 * is queued even if its consumer has never started yet: nothing published is dropped as unroutable.
 */
export const QUEUES: Record<string, readonly string[]> = {
  "order-service.payments": ["payment.succeeded"],
  "payment-service.orders": ["order.status_changed", "order.payment_rejected"],
  "notification-service.events": ["order.#", "payment.#", "stock.#", "import.completed"],
  "product-service.imports": ["catalog.bulk_import.requested"],
  "product-service.orders": ["order.status_changed"],
};

export interface Topology {
  exchange: string;
  queues: Record<string, readonly string[]>;
  /** A failed message waits this long in <queue>.retry, then goes back to <queue>. */
  retryDelayMs: number;
}
export const DEFAULT_TOPOLOGY: Topology = { exchange: EVENTS_EXCHANGE, queues: QUEUES, retryDelayMs: 10_000 };

/** The queue, its delayed-retry queue (TTL, then dead-lettered back to the queue) and its dead-letter queue. */
const queueDecls = (queue: string, retryDelayMs: number) => [
  { queue, durable: true },
  { queue: `${queue}.retry`, durable: true, arguments: { "x-message-ttl": retryDelayMs, "x-dead-letter-exchange": "", "x-dead-letter-routing-key": queue } },
  { queue: `${queue}.dead`, durable: true },
];

const declarations = (t: Topology, only?: string) => {
  const names = only ? [only] : Object.keys(t.queues);
  return {
    exchanges: [{ exchange: t.exchange, type: "topic", durable: true }],
    queues: names.flatMap((q) => queueDecls(q, t.retryDelayMs)),
    queueBindings: names.flatMap((q) => (t.queues[q] ?? []).map((routingKey) => ({ exchange: t.exchange, queue: q, routingKey }))),
  };
};

/** The process's RabbitMQ connection (RABBITMQ_URL) and its confirming publisher. Reconnects on its own. */
@Injectable()
export class Rabbit implements OnApplicationShutdown {
  private readonly log = new Logger(Rabbit.name);
  readonly conn: Connection;
  readonly publisher: Publisher;

  // @Optional: Nest passes undefined (the defaults); tests pass their own topology.
  constructor(@Optional() readonly topology: Topology = DEFAULT_TOPOLOGY, @Optional() url: string = process.env.RABBITMQ_URL ?? "amqp://guest:guest@localhost:5672") {
    this.conn = new Connection({ url, connectionName: process.env.npm_package_name, retryHigh: 5_000 });
    this.conn.on("error", (e) => this.log.warn(`RabbitMQ: ${e.message}`));
    const d = declarations(topology);
    // Publisher confirms: send() resolves once the broker has the message (persisted: durable queues + persistent messages).
    this.publisher = this.conn.createPublisher({ confirm: true, maxAttempts: 2, exchanges: d.exchanges, queues: d.queues, queueBindings: d.queueBindings });
    healthDeps.rabbit = this;
  }

  /** One event, as a persistent message whose id is the outbox row id; the correlation id of the change that wrote it rides as a header. */
  publish(row: OutboxRow) {
    const body = { id: row.id, type: row.type, v: EVENT_VERSION, occurredAt: row.createdAt.toISOString(), data: row.payload };
    const headers = row.correlationId ? { [CORRELATION_HEADER]: row.correlationId } : undefined;
    return this.publisher.send({ exchange: this.topology.exchange, routingKey: row.type, durable: true, messageId: row.id, contentType: "application/json", headers }, body);
  }

  /** After every consumer closed (their onModuleDestroy). */
  async onApplicationShutdown() {
    await this.publisher.close();
    await this.conn.close();
  }
}

export type OutboxSchema = "catalog" | "orders" | "payments";
export type OutboxRow = { id: string; type: string; payload: unknown; createdAt: Date; correlationId?: string | null };
/** OUTBOX_POLL_MS: how often the relay looks for new rows (default 500 ms: the 2 s admin toast budget). */
const RELAY_EVERY_MS = Number(process.env.OUTBOX_POLL_MS) || 500;
const RELAY_BATCH = 100;
/** OUTBOX_RETENTION_DAYS: published rows are deleted after this many days (default 7); checked hourly. */
const RETENTION_DAYS = Number(process.env.OUTBOX_RETENTION_DAYS) || 7;
const PRUNE_EVERY_MS = 3_600_000;
const PRUNE_BATCH = 5_000;
/** A claimed row is skipped by other relays this long; a relay that crashed before marking it sent is replaced after it. */
const LEASE_SECONDS = 10;

/**
 * Transactional outbox relay (R2), one per producing service: claims unpublished rows of `<schema>."OutboxEvent"` in one
 * statement (FOR UPDATE SKIP LOCKED, so replicas never take the same rows), publishes them in order with publisher
 * confirms, then marks them sent. A crash or broker error between publish and mark re-publishes after the lease: at
 * least once, never lost. ponytail: polls every 500 ms (latency budget of the 2 s admin toast); move to LISTEN/NOTIFY on
 * an unpooled connection if the polling load on the database ever matters.
 */
export class OutboxRelay implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(OutboxRelay.name);
  private readonly table: Prisma.Sql;
  private timer?: NodeJS.Timeout;
  private pruner?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly rabbit: Pick<Rabbit, "publish">,
    schema: OutboxSchema,
  ) {
    this.table = Prisma.raw(`"${schema}"."OutboxEvent"`); // a constant from the union above, never user input
  }

  onApplicationBootstrap() {
    this.timer = setInterval(() => void this.tick(), RELAY_EVERY_MS).unref();
    const prune = () => this.prune().catch((e: unknown) => this.log.warn(`outbox prune: ${String(e)}`));
    this.pruner = setInterval(() => void prune(), PRUNE_EVERY_MS).unref();
    setTimeout(() => void prune(), 60_000).unref(); // once soon after start, off the boot path
  }

  onModuleDestroy() {
    clearInterval(this.timer);
    clearInterval(this.pruner);
  }

  /** Deletes rows published more than `days` ago, in batches; returns how many. Every replica may run it (plain deletes). */
  async prune(days = RETENTION_DAYS): Promise<number> {
    let deleted = 0;
    for (;;) {
      const n = await this.prisma.db.$executeRaw`
        DELETE FROM ${this.table} WHERE id IN (
          SELECT id FROM ${this.table} WHERE "publishedAt" < (now() AT TIME ZONE 'UTC') - make_interval(days => ${days}) LIMIT ${PRUNE_BATCH})`;
      deleted += n;
      if (n < PRUNE_BATCH) return deleted;
    }
  }

  private async tick() {
    if (this.running) return;
    this.running = true;
    try {
      await this.relay();
    } catch (e) {
      this.log.warn(`outbox relay: ${String(e)}`); // database or broker down: the next tick (or the lease) retries
    } finally {
      this.running = false;
    }
  }

  /** Publishes due rows until none are left; returns how many were sent. `only`: these row ids (tests on a shared DB). */
  async relay(only?: string[]): Promise<number> {
    let sent = 0;
    for (;;) {
      const rows = await this.prisma.db.$queryRaw<OutboxRow[]>`
        UPDATE ${this.table} SET "leaseUntil" = (now() AT TIME ZONE 'UTC') + make_interval(secs => ${LEASE_SECONDS})
        WHERE id IN (
          SELECT id FROM ${this.table}
          WHERE "publishedAt" IS NULL AND ("leaseUntil" IS NULL OR "leaseUntil" <= (now() AT TIME ZONE 'UTC'))
            ${only ? Prisma.sql`AND id IN (${Prisma.join(only)})` : Prisma.empty}
          ORDER BY "createdAt", id LIMIT ${RELAY_BATCH} FOR UPDATE SKIP LOCKED)
        RETURNING id, type, payload, "createdAt", "correlationId"`;
      if (!rows.length) return sent;
      rows.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id));
      const done: string[] = [];
      try {
        for (const row of rows) {
          await this.rabbit.publish(row);
          done.push(row.id);
        }
      } finally {
        if (done.length) await this.prisma.db.$executeRaw`UPDATE ${this.table} SET "publishedAt" = (now() AT TIME ZONE 'UTC') WHERE id IN (${Prisma.join(done)})`;
      }
      sent += done.length;
      if (rows.length < RELAY_BATCH) return sent;
    }
  }
}

/** `providers: [Rabbit, outboxRelay("orders")]` */
export const outboxRelay = (schema: OutboxSchema): Provider => ({
  provide: OutboxRelay,
  useFactory: (prisma: PrismaService, rabbit: Rabbit) => new OutboxRelay(prisma, rabbit, schema),
  inject: [PrismaService, Rabbit],
});

export interface ConsumeOptions {
  /** Messages handled at once (and prefetched). Default 1. */
  concurrency?: number;
  /** Deliveries before a failing message goes to <queue>.dead. Default 30 (about 5 minutes with the 10 s retry delay). */
  maxAttempts?: number;
}

/**
 * Every message that ends in a dead-letter queue is logged at error level with `alert: "dead_letter"` (the queue, the
 * event type and id): the log-based alert of the runbook (docs/04-production-runbook.md) pages on it, since what the
 * handler did not do (pay an order, return stock, flag a refund) waits for a person to shovel <queue>.dead back.
 */
const deadLetterLog = (queue: string, fields: Record<string, unknown>, msg: string) => logger.error({ alert: "dead_letter", queue: `${queue}.dead`, ...fields }, msg);

/** Throw it from a handler for a message that can never succeed: it goes to the dead-letter queue at once. */
export class PoisonMessage extends Error {}

const ATTEMPT = "x-attempt";

/**
 * Consumes `queue` (declared with its retry and dead-letter queues and bindings, also after a reconnect). Each message is
 * parsed against the versioned event schemas, then given to `handler`:
 * - handler resolves: ack;
 * - handler throws: the message is re-published to <queue>.retry (comes back after the retry delay) with attempt + 1,
 *   then acked; after maxAttempts, or at once for PoisonMessage or an unparseable message: <queue>.dead (kept for a
 *   person to inspect and shovel back). If even that publish fails, the message is requeued (nack) as it was.
 * Unacked messages (a crash, a stop mid-handler) are redelivered by the broker: handlers must be idempotent.
 */
export function consumeEvents(rabbit: Rabbit, queue: string, handler: (e: DomainEvent) => Promise<void>, opts: ConsumeOptions = {}): Consumer {
  const log = new Logger(`consumer ${queue}`);
  const { concurrency = 1, maxAttempts = 30 } = opts;
  const d = declarations(rabbit.topology, queue);
  const forward = (msg: AsyncMessage, to: string, headers: Record<string, unknown>) =>
    rabbit.publisher.send({ exchange: "", routingKey: to, durable: true, messageId: msg.messageId, contentType: "application/json", headers: { ...msg.headers, ...headers } }, msg.body);

  const consumer = rabbit.conn.createConsumer(
    {
      queue,
      queueOptions: { durable: true },
      qos: { prefetchCount: concurrency },
      concurrency,
      exchanges: d.exchanges,
      queueBindings: d.queueBindings,
      requeue: true,
      lazy: true, // started once its retry and dead-letter queues exist (forwarding to a missing queue would drop the message)
    },
    // The handler (and its logs, gRPC calls and outbox rows) runs under the correlation id of the change that published
    // the event; an event without one (published before it existed) uses its own id.
    (msg) => withCorrelation(msg.headers?.[CORRELATION_HEADER] ?? msg.messageId, () => handle(msg)),
  );
  async function handle(msg: AsyncMessage) {
    const attempt = Number(msg.headers?.[ATTEMPT] ?? 1);
    const parsed = parseEvent(msg.body);
    if ("error" in parsed) {
      deadLetterLog(queue, { messageId: msg.messageId }, `unparseable message ${msg.messageId} -> ${queue}.dead: ${parsed.error}`);
      return forward(msg, `${queue}.dead`, { "x-error": parsed.error.slice(0, 500) });
    }
    try {
      await handler(parsed.event);
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      if (e instanceof PoisonMessage || attempt >= maxAttempts) {
        deadLetterLog(queue, { eventType: parsed.event.type, eventId: parsed.event.id, attempt }, `${parsed.event.type} ${parsed.event.id} failed ${attempt} time(s) -> ${queue}.dead: ${error}`);
        return forward(msg, `${queue}.dead`, { [ATTEMPT]: attempt, "x-error": error.slice(0, 500) });
      }
      log.warn(`${parsed.event.type} ${parsed.event.id} failed (attempt ${attempt}), retried later: ${error}`);
      return forward(msg, `${queue}.retry`, { [ATTEMPT]: attempt + 1, "x-error": error.slice(0, 500) });
    }
  }
  consumer.on("error", (e) => log.warn(String(e)));
  const declareAndStart = async (): Promise<void> => {
    try {
      for (const q of d.queues) await rabbit.conn.queueDeclare(q);
      consumer.start();
    } catch (e) {
      log.warn(`declaring ${queue}: ${String(e)}; retrying`);
      await new Promise((r) => setTimeout(r, 2_000));
      if (!closed) return declareAndStart();
    }
  };
  let closed = false;
  const close = consumer.close.bind(consumer);
  consumer.close = () => {
    closed = true;
    return close();
  };
  void declareAndStart();
  return consumer;
}
