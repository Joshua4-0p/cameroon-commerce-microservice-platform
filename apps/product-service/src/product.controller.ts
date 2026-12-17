import { Controller } from "@nestjs/common";
import { GrpcMethod } from "@nestjs/microservices";
import { status } from "@grpc/grpc-js";
import { Prisma, type Product as DbProduct, type ProductVariant as DbVariant } from "@repo/database";
import {
  createProductSchema,
  effectivePriceXaf,
  listProductsQuerySchema,
  normalizeIsbn,
  updateProductSchema,
  type z,
} from "@repo/contracts";
import { product } from "@repo/proto";
import { listAuditLog, PrismaService } from "@repo/service-kit";
import {
  assertImageUrls,
  lowStockEvent,
  mapDbError,
  nextSlug,
  parse,
  requireActor,
  rpcError,
  saveEvents,
  slugify,
  type Tx,
  writeAudit,
} from "./common";

type DbBook = DbProduct & { variants: DbVariant[] };

export const toVariant = (v: DbVariant, basePriceXaf: number): product.Variant => ({
  id: v.id,
  productId: v.productId,
  format: v.format,
  language: v.language,
  isbn13: v.isbn13,
  priceOverrideXaf: v.priceXaf ?? undefined,
  priceXaf: effectivePriceXaf(basePriceXaf, v.priceXaf),
  stockOnHand: v.stockOnHand,
  stockReserved: v.stockReserved,
  stockAvailable: v.stockOnHand - v.stockReserved,
  lowStockThreshold: v.lowStockThreshold,
  isActive: v.isActive,
});

export const toProduct = (p: DbBook): product.Product => ({
  id: p.id,
  categoryId: p.categoryId,
  title: p.title,
  subtitle: p.subtitle ?? undefined,
  authors: p.authors,
  publisher: p.publisher ?? undefined,
  publishedYear: p.publishedYear ?? undefined,
  pageCount: p.pageCount ?? undefined,
  slug: p.slug,
  description: p.description,
  priceXaf: p.priceXaf,
  imageUrls: p.imageUrls,
  isActive: p.isActive,
  variants: p.variants.map((v) => toVariant(v, p.priceXaf)),
  createdAt: p.createdAt.toISOString(),
  updatedAt: p.updatedAt.toISOString(),
});

const withVariants = (activeOnly = false) =>
  ({ variants: { where: activeOnly ? { isActive: true } : undefined, orderBy: { id: "asc" } } }) as const;

/** proto VariantInput -> contracts shape: proto has no null, so clear_price stands for `priceXaf: null` (base price). */
const variantIn = ({ clearPrice, ...v }: product.VariantInput) => ({ ...v, priceXaf: clearPrice ? null : v.priceXaf });

/** Audit actions for an edit (F24): price and activation changes get their own action so the viewer can filter them. */
export function auditActions(before: DbBook, after: DbBook): string[] {
  const actions: string[] = [];
  const priceOf = new Map(after.variants.map((v) => [v.id, effectivePriceXaf(after.priceXaf, v.priceXaf)]));
  const priceChanged =
    before.priceXaf !== after.priceXaf ||
    before.variants.some((v) => priceOf.has(v.id) && priceOf.get(v.id) !== effectivePriceXaf(before.priceXaf, v.priceXaf));
  if (priceChanged) actions.push("product.price_change");
  if (before.isActive !== after.isActive) actions.push(after.isActive ? "product.activate" : "product.deactivate");
  return actions.length ? actions : ["product.update"];
}

/** The book's category and its parent: the storefront pages to revalidate. */
async function categorySlugs(tx: Tx, ids: string[]) {
  const cats = await tx.category.findMany({ where: { id: { in: ids } }, include: { parent: true } });
  return [...new Set(cats.flatMap((c) => [c.slug, ...(c.parent ? [c.parent.slug] : [])]))];
}

const isbnConflict = "An edition with this ISBN-13 already exists";

@Controller()
export class ProductController
  implements
    Pick<
      product.ProductServiceController,
      "createProduct" | "updateProduct" | "getProduct" | "listProducts" | "getProductsByIds" | "getVariantsByIds" | "listAuditLog"
    >
{
  constructor(private readonly prisma: PrismaService) {}

  /** catalog.AuditLog (books, categories, stock, imports) for the admin viewer (F24). */
  @GrpcMethod(product.PRODUCT_SERVICE_NAME)
  listAuditLog(req: product.AuditLogRequest): Promise<product.AuditLogPage> {
    return listAuditLog(this.prisma.db.catalogAuditLog, req);
  }

  @GrpcMethod(product.PRODUCT_SERVICE_NAME)
  async createProduct(req: product.CreateProductRequest): Promise<product.ProductMutation> {
    requireActor(req.actorId);
    const { variants, ...book } = parse(createProductSchema, { ...req, actorId: undefined, variants: req.variants.map(variantIn) });
    assertImageUrls(book.imageUrls, "public/products");
    try {
      return await this.prisma.db.$transaction(async (tx) => {
        const base = slugify(book.title) || "livre";
        const taken = await tx.product.findMany({ where: { slug: { startsWith: base } }, select: { slug: true } });
        const created = await tx.product.create({
          data: {
            ...book,
            slug: nextSlug(
              base,
              taken.map((t) => t.slug),
            ),
            variants: { create: variants.map(({ id: _id, stockOnHand, ...v }) => ({ ...v, stockOnHand: stockOnHand ?? 0 })) },
          },
          include: withVariants(),
        });
        await this.initialStock(tx, created.variants, req.actorId);
        await saveEvents(
          tx,
          created.variants.map((v) => lowStockEvent(null, { ...v, title: created.title })),
        );
        await writeAudit(tx, { actorId: req.actorId, action: "product.create", entity: "Product", entityId: created.id, after: created });
        return { product: toProduct(created), categorySlugs: await categorySlugs(tx, [created.categoryId]) };
      });
    } catch (e) {
      mapDbError(e, isbnConflict);
    }
  }

  @GrpcMethod(product.PRODUCT_SERVICE_NAME)
  async updateProduct(req: product.UpdateProductRequest): Promise<product.ProductMutation> {
    requireActor(req.actorId);
    const { variants, ...book } = parse(updateProductSchema, {
      categoryId: req.categoryId,
      title: req.title,
      subtitle: req.subtitle,
      authors: req.authors?.values,
      publisher: req.publisher,
      publishedYear: req.publishedYear === 0 ? null : req.publishedYear,
      pageCount: req.pageCount === 0 ? null : req.pageCount,
      description: req.description,
      priceXaf: req.priceXaf,
      imageUrls: req.imageUrls?.values,
      isActive: req.isActive,
      variants: req.variants.length ? req.variants.map(variantIn) : undefined,
    });
    if (book.imageUrls) assertImageUrls(book.imageUrls, "public/products");
    try {
      return await this.prisma.db.$transaction(async (tx) => {
        const before = await tx.product.findUnique({ where: { id: req.id }, include: withVariants() });
        if (!before) throw rpcError(status.NOT_FOUND, "Book not found");
        for (const v of variants ?? []) {
          if (!("id" in v)) {
            const { stockOnHand, ...data } = v;
            const added = await tx.productVariant.create({ data: { ...data, productId: req.id, stockOnHand: stockOnHand ?? 0 } });
            await this.initialStock(tx, [added], req.actorId);
          } else if (before.variants.some((b) => b.id === v.id)) {
            // Partial patch: absent fields stay as they are (Prisma skips undefined). Stock is not patchable: it only
            // changes through inventory movements (AdjustStock, import).
            const { id, ...data } = v;
            await tx.productVariant.update({ where: { id }, data });
          } else throw rpcError(status.NOT_FOUND, `Edition ${v.id} does not belong to this book`);
        }
        const after = await tx.product.update({ where: { id: req.id }, data: book, include: withVariants() });
        const old = new Map(before.variants.map((v) => [v.id, v]));
        await saveEvents(
          tx,
          after.variants.map((v) => {
            const b = old.get(v.id);
            // Judged on the current stock (the patch above locked the row): only a threshold change can make it worse.
            return lowStockEvent(b ? { ...v, lowStockThreshold: b.lowStockThreshold } : null, { ...v, title: after.title });
          }),
        );
        for (const action of auditActions(before, after))
          await writeAudit(tx, { actorId: req.actorId, action, entity: "Product", entityId: req.id, before, after });
        return { product: toProduct(after), categorySlugs: await categorySlugs(tx, [before.categoryId, after.categoryId]) };
      });
    } catch (e) {
      mapDbError(e, isbnConflict);
    }
  }

  /** Opening stock is a movement like any other, so every unit on hand is explainable. */
  private async initialStock(tx: Tx, variants: DbVariant[], actorId: string) {
    const data = variants.filter((v) => v.stockOnHand > 0).map((v) => ({ variantId: v.id, delta: v.stockOnHand, reason: "INITIAL" as const, actorId }));
    if (data.length) await tx.stockMovement.createMany({ data });
  }

  @GrpcMethod(product.PRODUCT_SERVICE_NAME)
  async getProduct(req: product.GetProductRequest): Promise<product.Product> {
    const p = await this.prisma.db.product.findFirst({
      where: { OR: [{ id: req.idOrSlug }, { slug: req.idOrSlug }], ...(!req.includeInactive && { isActive: true }) },
      include: withVariants(!req.includeInactive),
    });
    if (!p) throw rpcError(status.NOT_FOUND, "Book not found");
    return toProduct(p);
  }

  @GrpcMethod(product.PRODUCT_SERVICE_NAME)
  async listProducts(req: product.ListProductsRequest): Promise<product.ProductPage> {
    const f = parse(listProductsQuerySchema, {
      category: req.category,
      q: req.q || undefined,
      inStock: req.inStockOnly,
      author: req.author,
      language: req.language,
      format: req.format,
      minPrice: req.minPrice,
      maxPrice: req.maxPrice,
      sort: req.sort || undefined,
      status: req.status || undefined,
      page: req.page || undefined,
      pageSize: req.pageSize || undefined,
    });
    const { where, rank } = buildFilter(f, req.includeInactive);
    const minPrice = Prisma.sql`(SELECT MIN(COALESCE(pv."priceXaf", p."priceXaf")) FROM catalog."ProductVariant" pv WHERE pv."productId" = p.id AND pv."isActive")`;
    const sort = f.sort ?? (rank ? "relevance" : "newest");
    const order = {
      relevance: rank ? Prisma.sql`${rank} DESC, p."createdAt" DESC` : Prisma.sql`p."createdAt" DESC`,
      newest: Prisma.sql`p."createdAt" DESC`,
      price_asc: Prisma.sql`${minPrice} ASC NULLS LAST`,
      price_desc: Prisma.sql`${minPrice} DESC NULLS LAST`,
    }[sort];

    const db = this.prisma.db;
    const [rows, [facets]] = await Promise.all([
      db.$queryRaw<{ id: string }[]>`SELECT p.id FROM catalog."Product" p WHERE ${where}
        ORDER BY ${order}, p.id LIMIT ${f.pageSize} OFFSET ${(f.page - 1) * f.pageSize}`,
      db.$queryRaw<FacetRow[]>`WITH f AS (SELECT p.id, p.authors, p."priceXaf" FROM catalog."Product" p WHERE ${where}),
        v AS (SELECT v."productId", v.language, v.format::text AS format, COALESCE(v."priceXaf", f."priceXaf") AS price
              FROM f JOIN catalog."ProductVariant" v ON v."productId" = f.id WHERE v."isActive")
        SELECT (SELECT count(*)::int FROM f) AS total,
          (SELECT coalesce(json_agg(x), '[]') FROM (SELECT a AS value, count(*)::int AS count FROM f, unnest(f.authors) a
            GROUP BY a ORDER BY count(*) DESC, a LIMIT 50) x) AS authors,
          (SELECT coalesce(json_agg(x), '[]') FROM (SELECT language AS value, count(DISTINCT "productId")::int AS count FROM v
            GROUP BY language ORDER BY 2 DESC, 1) x) AS languages,
          (SELECT coalesce(json_agg(x), '[]') FROM (SELECT format AS value, count(DISTINCT "productId")::int AS count FROM v
            GROUP BY format ORDER BY 2 DESC, 1) x) AS formats,
          (SELECT min(price) FROM v) AS "minPriceXaf", (SELECT max(price) FROM v) AS "maxPriceXaf"`,
    ]);
    const ids = rows.map((r) => r.id);
    const books = await db.product.findMany({ where: { id: { in: ids } }, include: withVariants(!req.includeInactive) });
    const byId = new Map(books.map((b) => [b.id, b]));
    return {
      items: ids.flatMap((id) => (byId.has(id) ? [toProduct(byId.get(id)!)] : [])),
      total: facets.total,
      page: f.page,
      pageSize: f.pageSize,
      facets: {
        authors: facets.authors,
        languages: facets.languages,
        formats: facets.formats,
        minPriceXaf: facets.minPriceXaf ?? undefined,
        maxPriceXaf: facets.maxPriceXaf ?? undefined,
      },
    };
  }

  /** Batch read for cart and orders: inactive books and editions are included, callers decide. */
  @GrpcMethod(product.PRODUCT_SERVICE_NAME)
  async getProductsByIds(req: product.ProductIds): Promise<product.ProductList> {
    const rows = await this.prisma.db.product.findMany({ where: { id: { in: req.ids } }, include: withVariants() });
    return { items: rows.map(toProduct) };
  }

  @GrpcMethod(product.PRODUCT_SERVICE_NAME)
  async getVariantsByIds(req: product.VariantIds): Promise<product.VariantDetailList> {
    const rows = await this.prisma.db.productVariant.findMany({ where: { id: { in: req.ids } }, include: { product: true } });
    return {
      items: rows.map(({ product: p, ...v }) => ({
        variant: toVariant(v, p.priceXaf),
        productId: p.id,
        title: p.title,
        slug: p.slug,
        authors: p.authors,
        imageUrl: p.imageUrls[0],
        productActive: p.isActive,
      })),
    };
  }
}

interface FacetRow {
  total: number;
  authors: product.Facet[];
  languages: product.Facet[];
  formats: product.Facet[];
  minPriceXaf: number | null;
  maxPriceXaf: number | null;
}

/**
 * Words become prefix terms ("harr pott" -> 'harr':* & 'pott':*), matched against `Product.search`; undefined without words.
 * unaccent() can emit tsquery syntax ("⑴" -> "(1)", "ʼ" -> "'"), so the query is built from the lexemes Postgres itself
 * extracts, quoted, and cast: never a syntax error. NFC + \p{M}: a decomposed "é" (e + U+0301) stays one word.
 */
export function prefixTsQuery(q: string): Prisma.Sql | undefined {
  const words = q.normalize("NFC").match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  if (!words.length) return undefined;
  return Prisma.sql`(SELECT string_agg('''' || replace(replace(l, '\\', '\\\\'), '''', '''''') || ''':*', ' & ')::tsquery
    FROM unnest(to_tsvector('simple', public.unaccent(${words.join(" ")}))) AS t(l))`;
}

/**
 * WHERE clause shared by the page and facet queries. Edition filters (language, format, stock, price) sit in ONE
 * EXISTS, so "French + in stock" means a French edition that is in stock. Public lists need an active edition.
 */
export function buildFilter(f: z.output<typeof listProductsQuerySchema>, includeInactive: boolean) {
  const conds: Prisma.Sql[] = [];
  if (!includeInactive) conds.push(Prisma.sql`p."isActive"`);
  else if (f.status) conds.push(Prisma.sql`p."isActive" = ${f.status === "active"}`);
  if (f.category)
    conds.push(Prisma.sql`p."categoryId" IN (WITH RECURSIVE t AS (
      SELECT id FROM catalog."Category" WHERE id = ${f.category} OR slug = ${f.category}
      UNION ALL SELECT c.id FROM catalog."Category" c JOIN t ON c."parentId" = t.id) SELECT id FROM t)`);
  if (f.author) conds.push(Prisma.sql`${f.author} = ANY(p.authors)`);

  const v: Prisma.Sql[] = [];
  if (!includeInactive) v.push(Prisma.sql`v."isActive"`);
  if (f.language) v.push(Prisma.sql`v.language = ${f.language}`);
  if (f.format) v.push(Prisma.sql`v.format::text = ${f.format}`);
  if (f.inStock) v.push(Prisma.sql`v."stockOnHand" - v."stockReserved" > 0`);
  if (f.minPrice !== undefined) v.push(Prisma.sql`COALESCE(v."priceXaf", p."priceXaf") >= ${f.minPrice}`);
  if (f.maxPrice !== undefined) v.push(Prisma.sql`COALESCE(v."priceXaf", p."priceXaf") <= ${f.maxPrice}`);
  if (v.length)
    conds.push(Prisma.sql`EXISTS (SELECT 1 FROM catalog."ProductVariant" v WHERE v."productId" = p.id AND ${Prisma.join(v, " AND ")})`);

  let rank: Prisma.Sql | undefined;
  if (f.q) {
    const parts: Prisma.Sql[] = [];
    const tsq = prefixTsQuery(f.q);
    if (tsq) {
      parts.push(Prisma.sql`p.search @@ ${tsq}`);
      rank = Prisma.sql`ts_rank(p.search, ${tsq})`;
    }
    // ISBNs live on the editions: a query of 10-13 digits (hyphens allowed) also matches ISBN prefixes.
    const isbn = normalizeIsbn(f.q);
    if (/^\d{10,13}$/.test(isbn))
      parts.push(
        Prisma.sql`EXISTS (SELECT 1 FROM catalog."ProductVariant" iv WHERE iv."productId" = p.id AND iv.isbn13 LIKE ${`${isbn}%`}${
          includeInactive ? Prisma.empty : Prisma.sql` AND iv."isActive"`
        })`,
      );
    conds.push(parts.length ? Prisma.sql`(${Prisma.join(parts, " OR ")})` : Prisma.sql`FALSE`);
  }
  return { where: conds.length ? Prisma.join(conds, " AND ") : Prisma.sql`TRUE`, rank };
}
