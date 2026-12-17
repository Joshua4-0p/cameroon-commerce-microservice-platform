// Domain events (R2) on the RabbitMQ topic exchange `ecommerce.events`. The routing key is the event type. Producers
// write the data into their Outbox table in the same transaction as the change; the relay wraps it in the envelope.
// Versioned: a breaking change adds a new `v` (and schema) instead of changing these; consumers dead-letter what they
// cannot parse.
import { z } from "zod";
import { ORDER_STATUSES, PAYMENT_CHANNELS } from "./constants";

export const EVENTS_EXCHANGE = "ecommerce.events";
export const EVENT_VERSION = 1;

const id = z.string().min(1);
const xaf = z.number().int();

const stockLevel = z.object({
  variantId: id,
  productId: id,
  isbn13: z.string(),
  title: z.string(),
  stockOnHand: z.number().int(),
  stockReserved: z.number().int(),
  available: z.number().int(),
  lowStockThreshold: z.number().int(),
});

/** Data of each event type, version 1. */
export const EVENT_SCHEMAS = {
  "order.created": z.object({ orderId: id, number: z.string(), userId: id, totalXaf: xaf, itemCount: z.number().int() }),
  /** Every status change (G2). paymentId: the payment that paid the order, on the change to PAID and every change after it. */
  "order.status_changed": z.object({
    orderId: id,
    number: z.string(),
    userId: id,
    from: z.enum(ORDER_STATUSES).nullable(),
    to: z.enum(ORDER_STATUSES),
    paymentId: id.optional(),
    reason: z.string().optional(),
  }),
  /** A successful payment that will never pay its order (paid too late with no copies left, paid twice, order gone): refund it (G5). */
  "order.payment_rejected": z.object({ orderId: id, paymentId: id, userId: id, number: z.string(), error: z.string(), reason: z.string() }),
  "payment.succeeded": z.object({ paymentId: id, orderId: id, orderNumber: z.string(), userId: id, channel: z.enum(PAYMENT_CHANNELS), amountXaf: xaf, chargedXaf: xaf }),
  /** FAILED (declined, refused, or taken with the wrong amount: needsRefund) or EXPIRED (not approved in time). */
  "payment.failed": z.object({
    paymentId: id,
    orderId: id,
    orderNumber: z.string(),
    userId: id,
    channel: z.enum(PAYMENT_CHANNELS),
    status: z.enum(["FAILED", "EXPIRED"]),
    reason: z.string(),
    needsRefund: z.boolean(),
    amountXaf: xaf,
    chargedXaf: xaf,
  }),
  "stock.low": stockLevel,
  "stock.out": stockLevel,
  "import.completed": z.object({
    jobId: id,
    actorId: id,
    status: z.enum(["DONE", "FAILED"]),
    dryRun: z.boolean(),
    totalRows: z.number().int(),
    failedRows: z.number().int(),
    createdRows: z.number().int(),
    updatedRows: z.number().int(),
    error: z.string().optional(),
  }),
  /** The bulk-import work queue (durable; redelivered if product-service stops mid-job). */
  "catalog.bulk_import.requested": z.object({ jobId: id }),
} as const;

export type EventType = keyof typeof EVENT_SCHEMAS;
export const EVENT_TYPES = Object.keys(EVENT_SCHEMAS) as EventType[];
export type EventData<T extends EventType> = z.infer<(typeof EVENT_SCHEMAS)[T]>;

/** What a consumer receives: `id` is the outbox row id (stable across redeliveries and relay retries). */
export type DomainEvent = { [T in EventType]: { id: string; type: T; v: typeof EVENT_VERSION; occurredAt: string; data: EventData<T> } }[EventType];

const envelope = z.object({ id, type: z.enum(EVENT_TYPES as [EventType, ...EventType[]]), v: z.literal(EVENT_VERSION), occurredAt: z.string(), data: z.unknown() });

/** A message body -> a typed event, or an error message (the consumer dead-letters it: retrying cannot fix it). */
export function parseEvent(body: unknown): { event: DomainEvent } | { error: string } {
  const e = envelope.safeParse(body);
  if (!e.success) return { error: `envelope: ${e.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}` };
  const d = EVENT_SCHEMAS[e.data.type].safeParse(e.data.data);
  if (!d.success) return { error: `${e.data.type}: ${d.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}` };
  return { event: { ...e.data, data: d.data } as DomainEvent };
}

type Json = string | number | boolean | null | Json[] | { [k: string]: Json };

/**
 * An outbox row for `tx.<schema>OutboxEvent.create({ data: outboxEvent(...) })`, type-checked against the schema of its
 * type. Write it with the SAME transaction client as the change it reports.
 */
export const outboxEvent = <T extends EventType>(type: T, aggregateId: string, data: EventData<T>) => ({
  type,
  aggregateId,
  payload: JSON.parse(JSON.stringify(data)) as { [k: string]: Json }, // undefined keys dropped
});
