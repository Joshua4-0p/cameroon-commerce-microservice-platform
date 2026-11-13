import { Controller } from "@nestjs/common";
import { GrpcMethod } from "@nestjs/microservices";
import { status } from "@grpc/grpc-js";
import { Prisma, type ProductVariant as DbVariant } from "@repo/database";
import { adjustStockSchema, type InventoryStatus, inventoryQuerySchema, movementsQuerySchema, normalizeIsbn } from "@repo/contracts";
import { product } from "@repo/proto";
import { PrismaService } from "@repo/service-kit";
import { parse, requireActor, rpcError, writeAudit } from "./common";
import { prefixTsQuery, toVariant } from "./product.controller";

type StockFields = Pick<DbVariant, "stockOnHand" | "stockReserved" | "lowStockThreshold">;

/** Badge rule (§11.6), same as the storefront: out when nothing is available, low at or under the threshold. */
export const stockStatus = (v: StockFields): InventoryStatus => {
  const available = v.stockOnHand - v.stockReserved;
  return available <= 0 ? "out" : available <= v.lowStockThreshold ? "low" : "in";
};
const RANK: Record<InventoryStatus, number> = { in: 0, low: 1, out: 2 };

/**
 * Low-stock detection, run after every stock change of an existing edition (plan Phase 3). Returns the outbox row to
 * insert in the SAME transaction when the level gets worse (in -> low, in/low -> out), so an edition that is already
 * low does not raise a new alert on every sale; recovering raises nothing. The Phase 7 relay publishes these rows.
 */
export function lowStockEvent(
  before: StockFields,
  after: StockFields & Pick<DbVariant, "id" | "productId" | "isbn13"> & { title: string },
): Prisma.CatalogOutboxEventCreateManyInput | undefined {
  const level = stockStatus(after);
  if (RANK[level] <= RANK[stockStatus(before)]) return undefined;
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

interface InventoryDbRow extends StockFields {
  variantId: string;
  productId: string;
  title: string;
  slug: string;
  authors: string[];
  imageUrl: string | null;
  format: string;
  language: string;
  isbn13: string;
  isActive: boolean;
  productActive: boolean;
}

@Controller()
export class InventoryController implements Pick<product.ProductServiceController, "adjustStock" | "listStockMovements" | "listInventory"> {
  constructor(private readonly prisma: PrismaService) {}

  /** One transaction: the stock change, its StockMovement, an audit row and (on a worse level) a low-stock outbox row. */
  @GrpcMethod(product.PRODUCT_SERVICE_NAME)
  async adjustStock(req: product.AdjustStockRequest): Promise<product.StockAdjustment> {
    requireActor(req.actorId);
    const b = parse(adjustStockSchema, { reason: req.reason, delta: req.delta, newOnHand: req.newOnHand, note: req.note });
    const target = Prisma.sql`COALESCE(${b.newOnHand ?? null}::int, o.old + ${b.delta ?? 0}::int)`;
    return this.prisma.db.$transaction(async (tx) => {
      // ONE conditional statement (R4 style): the FOR UPDATE sub-select locks the row and reads its latest count, so
      // concurrent adjustments queue instead of losing updates; the WHERE keeps on hand >= reserved (>= 0, DB CHECK).
      const [row] = await tx.$queryRaw<(DbVariant & { old: number })[]>`
        UPDATE catalog."ProductVariant" v SET "stockOnHand" = ${target}, "updatedAt" = now()
        FROM (SELECT id, "stockOnHand" AS old FROM catalog."ProductVariant" WHERE id = ${req.variantId} FOR UPDATE) o
        WHERE v.id = o.id AND ${target} >= v."stockReserved"
        RETURNING v.*, o.old`;
      if (!row) {
        const v = await tx.productVariant.findUnique({ where: { id: req.variantId } });
        if (!v) throw rpcError(status.NOT_FOUND, "Edition not found");
        throw rpcError(
          status.FAILED_PRECONDITION,
          v.stockReserved
            ? `On hand cannot go below the ${v.stockReserved} copies reserved for pending orders (${v.stockOnHand} on hand)`
            : `On hand cannot go below 0 (${v.stockOnHand} on hand)`,
        );
      }
      const { old, ...variant } = row;
      const delta = variant.stockOnHand - old;
      const book = await tx.product.findUniqueOrThrow({ where: { id: variant.productId }, select: { slug: true, title: true, priceXaf: true } });
      if (delta !== 0) {
        await tx.stockMovement.create({ data: { variantId: variant.id, delta, reason: b.reason, note: b.note, actorId: req.actorId } });
        await writeAudit(tx, {
          actorId: req.actorId,
          action: "stock.adjust",
          entity: "ProductVariant",
          entityId: variant.id,
          before: { stockOnHand: old, stockReserved: variant.stockReserved },
          after: { stockOnHand: variant.stockOnHand, stockReserved: variant.stockReserved, delta, reason: b.reason, note: b.note },
        });
        const event = lowStockEvent({ ...variant, stockOnHand: old }, { ...variant, title: book.title });
        if (event) await tx.catalogOutboxEvent.create({ data: event });
      }
      return { variant: toVariant(variant, book.priceXaf), delta, productSlug: book.slug };
    });
  }

  @GrpcMethod(product.PRODUCT_SERVICE_NAME)
  async listStockMovements(req: product.StockMovementsRequest): Promise<product.StockMovementPage> {
    const { page, pageSize } = parse(movementsQuerySchema, { page: req.page || undefined, pageSize: req.pageSize || undefined });
    const where = { variantId: req.variantId };
    const [rows, total] = await Promise.all([
      this.prisma.db.stockMovement.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: (page - 1) * pageSize, take: pageSize }),
      this.prisma.db.stockMovement.count({ where }),
    ]);
    return {
      items: rows.map((m) => ({
        id: m.id,
        delta: m.delta,
        reason: m.reason,
        note: m.note ?? undefined,
        refId: m.refId ?? undefined,
        actorId: m.actorId ?? undefined,
        createdAt: m.createdAt.toISOString(),
      })),
      total,
      page,
      pageSize,
    };
  }

  /** Admin inventory table: one row per edition (inactive included), searchable by title/author words or ISBN digits. */
  @GrpcMethod(product.PRODUCT_SERVICE_NAME)
  async listInventory(req: product.InventoryRequest): Promise<product.InventoryPage> {
    const f = parse(inventoryQuerySchema, { q: req.q || undefined, status: req.status || undefined, page: req.page || undefined, pageSize: req.pageSize || undefined });
    const conds: Prisma.Sql[] = [];
    if (f.q) {
      const parts: Prisma.Sql[] = [];
      const tsq = prefixTsQuery(f.q);
      if (tsq) parts.push(Prisma.sql`p.search @@ ${tsq}`);
      const digits = normalizeIsbn(f.q);
      if (/^\d{3,13}$/.test(digits)) parts.push(Prisma.sql`v.isbn13 LIKE ${`${digits}%`}`);
      conds.push(parts.length ? Prisma.sql`(${Prisma.join(parts, " OR ")})` : Prisma.sql`FALSE`);
    }
    const available = Prisma.sql`(v."stockOnHand" - v."stockReserved")`;
    if (f.status === "out") conds.push(Prisma.sql`${available} <= 0`);
    if (f.status === "low") conds.push(Prisma.sql`${available} > 0 AND ${available} <= v."lowStockThreshold"`);
    if (f.status === "in") conds.push(Prisma.sql`${available} > v."lowStockThreshold"`);
    const where = conds.length ? Prisma.join(conds, " AND ") : Prisma.sql`TRUE`;
    const from = Prisma.sql`FROM catalog."ProductVariant" v JOIN catalog."Product" p ON p.id = v."productId" WHERE ${where}`;

    const [rows, [{ total }]] = await Promise.all([
      this.prisma.db.$queryRaw<InventoryDbRow[]>`SELECT v.id AS "variantId", v."productId", p.title, p.slug, p.authors,
          p."imageUrls"[1] AS "imageUrl", v.format::text AS format, v.language, v.isbn13, v."stockOnHand", v."stockReserved",
          v."lowStockThreshold", v."isActive", p."isActive" AS "productActive"
        ${from} ORDER BY p.title, p.id, v.language, v.format, v.id LIMIT ${f.pageSize} OFFSET ${(f.page - 1) * f.pageSize}`,
      this.prisma.db.$queryRaw<{ total: number }[]>`SELECT count(*)::int AS total ${from}`,
    ]);
    return {
      items: rows.map((r) => ({
        ...r,
        imageUrl: r.imageUrl ?? undefined,
        stockAvailable: r.stockOnHand - r.stockReserved,
        status: stockStatus(r),
      })),
      total,
      page: f.page,
      pageSize: f.pageSize,
    };
  }
}
