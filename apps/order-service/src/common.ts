import { Metadata, status } from "@grpc/grpc-js";
import { RpcException } from "@nestjs/microservices";
import type { z } from "@repo/contracts";
import { type Location as DbLocation, Prisma, type ShippingRate as DbRate } from "@repo/database";
import { ERROR_DETAILS_KEY, type order } from "@repo/proto";
import { firstValueFrom, type Observable } from "rxjs";

// ponytail: rpcError / parse / slugify / writeAudit mirror product-service's common.ts; move them to service-kit when a third service needs them.

export type Tx = Prisma.TransactionClient;

/** `details`: a JSON object sent as error-details metadata; the gateway merges it into the HTTP error body. */
export function rpcError(code: status, message: string, details?: object) {
  if (!details) return new RpcException({ code, message });
  const metadata = new Metadata();
  metadata.set(ERROR_DETAILS_KEY, JSON.stringify(details));
  return new RpcException({ code, message, metadata });
}

/** Calls another service; its gRPC error (code, message, error-details) reaches our own caller unchanged. */
export async function remote<T>(call: Observable<T>): Promise<T> {
  try {
    return await firstValueFrom(call);
  } catch (e) {
    const err = e as { code?: unknown; details?: unknown; metadata?: { get?(key: string): unknown[] } };
    if (typeof err.code !== "number") throw e;
    const raw = err.metadata?.get?.(ERROR_DETAILS_KEY)[0];
    throw rpcError(err.code, String(err.details ?? "Upstream service error"), raw ? (JSON.parse(String(raw)) as object) : undefined);
  }
}

/** Same zod schemas as the gateway: the service does not trust its callers' validation. */
export function parse<S extends z.ZodType>(schema: S, data: unknown): z.output<S> {
  const r = schema.safeParse(data);
  if (!r.success) throw rpcError(status.INVALID_ARGUMENT, r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  return r.data;
}

/** "Bépanda" and "bepanda " -> "bepanda": sibling names are unique on it, and typed quarters are matched on it. */
export const slugify = (name: string) =>
  name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 80)
    .replace(/^-+|-+$/g, "");

/** Audit log writer (F24), same shape as auth/catalog: call it with the SAME transaction client as the change. */
export const writeAudit = (
  tx: Tx,
  entry: { actorId: string; action: string; entity: string; entityId: string; before?: object | null; after?: object | null },
) =>
  tx.ordersAuditLog.create({
    data: {
      ...entry,
      // JSON round-trip: Dates become ISO strings, undefined keys disappear.
      before: entry.before ? (JSON.parse(JSON.stringify(entry.before)) as Prisma.InputJsonObject) : Prisma.DbNull,
      after: entry.after ? (JSON.parse(JSON.stringify(entry.after)) as Prisma.InputJsonObject) : Prisma.DbNull,
    },
  });

export const requireField = (value: string, name: string) => {
  if (!value) throw rpcError(status.INVALID_ARGUMENT, `${name} is required`);
};

export const toLocation = (l: DbLocation): order.Location => ({
  id: l.id,
  name: l.name,
  nameEn: l.nameEn ?? undefined,
  level: l.level,
  parentId: l.parentId ?? undefined,
  isActive: l.isActive,
  sortOrder: l.sortOrder,
});

export const toRate = (r: DbRate): order.ShippingRate => ({
  locationId: r.locationId,
  feeXaf: r.feeXaf,
  etaMinDays: r.etaMinDays,
  etaMaxDays: r.etaMaxDays,
  isActive: r.isActive,
  updatedAt: r.updatedAt.toISOString(),
});

const collator = new Intl.Collator("fr", { sensitivity: "base", numeric: true });
/** Display order: sortOrder, then name the French way ("Édéa" next to "Ebolowa", "Douala IIe" before "Douala Xe"). */
export const bySortThenName = (a: DbLocation, b: DbLocation) => a.sortOrder - b.sortOrder || collator.compare(a.name, b.name);

/** Root first, the node itself last. Empty when the id is unknown. One query. */
export async function pathOf(db: Tx, id: string): Promise<DbLocation[]> {
  const rows = await db.$queryRaw<{ id: string; depth: number }[]>`
    WITH RECURSIVE up AS (
      SELECT id, "parentId", 0 AS depth FROM orders."Location" WHERE id = ${id}
      UNION ALL
      SELECT l.id, l."parentId", up.depth + 1 FROM orders."Location" l JOIN up ON l.id = up."parentId"
    )
    SELECT id, depth FROM up`;
  if (!rows.length) return [];
  const depth = new Map(rows.map((r) => [r.id, Number(r.depth)]));
  const nodes = await db.location.findMany({ where: { id: { in: rows.map((r) => r.id) } } });
  return nodes.sort((a, b) => depth.get(b.id)! - depth.get(a.id)!);
}

/** Ids of every descendant of `parentId` at `level`; with activeOnly, inactive nodes and everything under them are skipped. */
export async function descendantIds(db: Tx, parentId: string, level: string, activeOnly: boolean): Promise<string[]> {
  const rows = await db.$queryRaw<{ id: string }[]>`
    WITH RECURSIVE down AS (
      SELECT id, level FROM orders."Location" WHERE "parentId" = ${parentId} AND ("isActive" OR NOT ${activeOnly})
      UNION ALL
      SELECT l.id, l.level FROM orders."Location" l JOIN down ON l."parentId" = down.id WHERE l."isActive" OR NOT ${activeOnly}
    )
    SELECT id FROM down WHERE level::text = ${level}`;
  return rows.map((r) => r.id);
}
