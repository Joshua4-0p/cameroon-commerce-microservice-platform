import { RpcException } from "@nestjs/microservices";
import { Metadata, status } from "@grpc/grpc-js";
import { ERROR_DETAILS_KEY } from "@repo/proto";
import { Prisma, type ProductVariant as DbVariant } from "@repo/database";
import { type ImageFolder, type InventoryStatus, isPublicImageUrl, type z } from "@repo/contracts";

export type Tx = Prisma.TransactionClient;

type StockFields = Pick<DbVariant, "stockOnHand" | "stockReserved" | "lowStockThreshold">;
type OutboxRow = Prisma.CatalogOutboxEventCreateManyInput;

/** Badge rule (§11.6), same as the storefront: out when nothing is available, low at or under the threshold. */
export const stockStatus = (v: StockFields): InventoryStatus => {
  const available = v.stockOnHand - v.stockReserved;
  return available <= 0 ? "out" : available <= v.lowStockThreshold ? "low" : "in";
};
const RANK: Record<InventoryStatus, number> = { in: 0, low: 1, out: 2 };

/**
 * THE low-stock rule (plan Phase 3), used by every write that changes stock or a threshold or creates an edition.
 * Returns the outbox row to insert in the SAME transaction when the level gets worse (in -> low, in/low -> out).
 * `before` is null for a new edition: it counts as "in", so an edition created at/under its threshold or at 0 raises one.
 * An edition already low raises nothing more on each sale; recovering raises nothing. The Phase 7 relay publishes these.
 */
export function lowStockEvent(
  before: StockFields | null,
  after: StockFields & Pick<DbVariant, "id" | "productId" | "isbn13"> & { title: string },
): OutboxRow | undefined {
  const level = stockStatus(after);
  if (RANK[level] <= (before ? RANK[stockStatus(before)] : RANK.in)) return undefined;
  return {
    type: level === "out" ? "stock.out" : "stock.low",
    aggregateId: after.id,
    payload: {
      variantId: after.id,
      productId: after.productId,
      isbn13: after.isbn13,
      title: after.title,
      stockOnHand: after.stockOnHand,
      stockReserved: after.stockReserved,
      available: after.stockOnHand - after.stockReserved,
      lowStockThreshold: after.lowStockThreshold,
    },
  };
}

/** Inserts what lowStockEvent returned (undefined = no event), in the caller's transaction. */
export async function saveEvents(tx: Tx, events: (OutboxRow | undefined)[]) {
  const data = events.filter((e) => e !== undefined);
  if (data.length) await tx.catalogOutboxEvent.createMany({ data });
}

/** `details`: a JSON object sent as error-details metadata; the gateway merges it into the HTTP error body. */
export function rpcError(code: status, message: string, details?: object) {
  if (!details) return new RpcException({ code, message });
  const metadata = new Metadata();
  metadata.set(ERROR_DETAILS_KEY, JSON.stringify(details));
  return new RpcException({ code, message, metadata });
}

/** Same zod schemas as the gateway: the service does not trust its callers' validation. */
export function parse<S extends z.ZodType>(schema: S, data: unknown): z.output<S> {
  const r = schema.safeParse(data);
  if (!r.success) throw rpcError(status.INVALID_ARGUMENT, r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  return r.data;
}

/** "Électronique & Maison" -> "electronique-maison" (French accents are common here). */
export const slugify = (name: string) =>
  name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 80)
    .replace(/^-+|-+$/g, "");

/** First free slug among base, base-2, base-3... given the slugs already taken that start with base. */
export function nextSlug(base: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  if (!used.has(base)) return base;
  for (let i = 2; ; i++) if (!used.has(`${base}-${i}`)) return `${base}-${i}`;
}

/** Image URLs must point at an object uploaded through POST /admin/uploads/sign into `folder`. */
export function assertImageUrls(urls: readonly (string | null | undefined)[], folder: ImageFolder) {
  const list = urls.filter((u): u is string => !!u);
  if (!list.length) return;
  const base = process.env.S3_PUBLIC_BASE_URL;
  if (!base) throw rpcError(status.FAILED_PRECONDITION, "S3_PUBLIC_BASE_URL is not configured");
  const bad = list.find((u) => !isPublicImageUrl(u, base, folder));
  if (bad) throw rpcError(status.INVALID_ARGUMENT, `Image URL must be an upload under ${base}/${folder}/: ${bad}`);
}

/** Audit log writer (F24), same as auth-service: call it with the SAME transaction client as the change. */
export const writeAudit = (
  tx: Tx,
  entry: { actorId: string; action: string; entity: string; entityId: string; before?: object | null; after?: object | null },
) =>
  tx.catalogAuditLog.create({
    data: {
      ...entry,
      // JSON round-trip: Dates become ISO strings, undefined keys disappear.
      before: entry.before ? (JSON.parse(JSON.stringify(entry.before)) as Prisma.InputJsonObject) : Prisma.DbNull,
      after: entry.after ? (JSON.parse(JSON.stringify(entry.after)) as Prisma.InputJsonObject) : Prisma.DbNull,
    },
  });

export const requireActor = (actorId: string) => {
  if (!actorId) throw rpcError(status.INVALID_ARGUMENT, "actorId is required");
};

/** Unique violation / bad foreign key, as gRPC errors the gateway maps to 409 / 400. */
export function mapDbError(e: unknown, conflictMessage: string): never {
  if (e instanceof Prisma.PrismaClientKnownRequestError) {
    if (e.code === "P2002") throw rpcError(status.ALREADY_EXISTS, conflictMessage);
    if (e.code === "P2003") throw rpcError(status.INVALID_ARGUMENT, "Unknown category");
  }
  throw e;
}
