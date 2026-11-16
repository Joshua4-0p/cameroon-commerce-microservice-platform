// Integration tests against the dev DB (CI: a Neon branch per run). Every row carries a random tag and is deleted afterwards.
import { status } from "@grpc/grpc-js";
import { RpcException } from "@nestjs/microservices";
import { product } from "@repo/proto";
import { PrismaService } from "@repo/service-kit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CategoryController } from "./category.controller";
import { nextSlug, slugify } from "./common";
import { ProductController } from "./product.controller";

const BASE = "https://test-bucket.s3.us-east-1.amazonaws.com";
process.env.S3_PUBLIC_BASE_URL = BASE;

const tag = `t${Math.random().toString(36).slice(2, 8)}`; // a word unique to this run, searchable
const actorId = "00000000-0000-7000-8000-000000000001";

/** A random valid ISBN-13 (978 + 9 random digits + checksum). */
function isbn() {
  const d = `978${String(Math.floor(Math.random() * 1e9)).padStart(9, "0")}`;
  const sum = [...d].reduce((s, c, i) => s + Number(c) * (i % 2 ? 3 : 1), 0);
  return d + ((10 - (sum % 10)) % 10);
}
const codeOf = (p: Promise<unknown>) =>
  p.then(
    () => "resolved",
    (e: unknown) => (e instanceof RpcException ? (e.getError() as { code: status }).code : e),
  );

describe("slugs", () => {
  it("slugify strips accents and punctuation", () => {
    expect(slugify("L'Étranger : roman")).toBe("l-etranger-roman");
    expect(slugify("Albums 0–5 ans")).toBe("albums-0-5-ans");
    expect(slugify("!!!")).toBe("");
  });
  it("nextSlug picks the first free suffix", () => {
    expect(nextSlug("a", [])).toBe("a");
    expect(nextSlug("a", ["a", "a-2", "a-b"])).toBe("a-3");
  });
});

const prisma = new PrismaService();
const cats = new CategoryController(prisma);
const books = new ProductController(prisma);
const productIds: string[] = [];
const categoryIds: string[] = [];

afterAll(async () => {
  if (!process.env.DATABASE_URL) return;
  const variants = await prisma.db.productVariant.findMany({ where: { productId: { in: productIds } }, select: { id: true } });
  await prisma.db.stockMovement.deleteMany({ where: { variantId: { in: variants.map((v) => v.id) } } });
  await prisma.db.catalogOutboxEvent.deleteMany({ where: { aggregateId: { in: variants.map((v) => v.id) } } });
  await prisma.db.product.deleteMany({ where: { id: { in: productIds } } }); // variants cascade
  await prisma.db.category.deleteMany({ where: { id: { in: categoryIds }, parentId: { not: null } } });
  await prisma.db.category.deleteMany({ where: { id: { in: categoryIds } } });
  await prisma.db.catalogAuditLog.deleteMany({ where: { entityId: { in: [...productIds, ...categoryIds] } } });
  await prisma.onModuleDestroy();
});

describe.skipIf(!process.env.DATABASE_URL)("product-service against the database", () => {
  let top: product.Category, sub: product.Category, book: product.Product;
  const frIsbn = isbn();
  const enIsbn = isbn();

  const create = async (over: Partial<product.CreateProductRequest> = {}) => {
    const r = await books.createProduct({
      categoryId: sub.id,
      title: `Livre ${tag}`,
      authors: ["Test Author"],
      description: "",
      priceXaf: 5000,
      imageUrls: [],
      isActive: true,
      variants: [{ format: "PAPERBACK", language: "fr", isbn13: isbn(), lowStockThreshold: 5, isActive: true, stockOnHand: 1, clearPrice: false }],
      actorId,
      ...over,
    });
    productIds.push(r.product!.id);
    return r;
  };

  beforeAll(async () => {
    top = await cats.createCategory({ nameFr: `Haut ${tag}`, nameEn: `Top ${tag}`, actorId });
    categoryIds.push(top.id);
    sub = await cats.createCategory({ nameFr: `Sous ${tag}`, nameEn: `Sub ${tag}`, parentId: top.id, sortOrder: 2, actorId });
    categoryIds.push(sub.id);
    const r = await create({
      title: `Mémoires ${tag} d'outre-tombe`,
      subtitle: "Édition intégrale",
      authors: [`Chateaubriand ${tag}`],
      priceXaf: 6000,
      imageUrls: [`${BASE}/public/products/2026/front.webp`, `${BASE}/public/products/2026/back.webp`],
      variants: [
        { format: "PAPERBACK", language: "fr", isbn13: frIsbn, lowStockThreshold: 3, isActive: true, stockOnHand: 4, clearPrice: false },
        { format: "HARDCOVER", language: "en", isbn13: enIsbn, priceXaf: 12000, lowStockThreshold: 2, isActive: true, stockOnHand: 0, clearPrice: false },
      ],
    });
    book = r.product!;
    expect(r.categorySlugs.sort()).toEqual([top.slug, sub.slug].sort());
  });

  it("creates a book with two editions, effective prices, opening stock movements and an audit row", async () => {
    expect(book.slug).toBe(`memoires-${tag}-d-outre-tombe`);
    const [fr, en] = [book.variants.find((v) => v.isbn13 === frIsbn)!, book.variants.find((v) => v.isbn13 === enIsbn)!];
    expect(fr).toMatchObject({ format: "PAPERBACK", priceXaf: 6000, priceOverrideXaf: undefined, stockAvailable: 4 });
    expect(en).toMatchObject({ format: "HARDCOVER", priceXaf: 12000, priceOverrideXaf: 12000, stockAvailable: 0 });
    expect(await prisma.db.stockMovement.findMany({ where: { variantId: { in: [fr.id, en.id] } } })).toMatchObject([
      { variantId: fr.id, delta: 4, reason: "INITIAL" },
    ]);
    expect(await prisma.db.catalogAuditLog.count({ where: { entityId: book.id, action: "product.create" } })).toBe(1);
  });

  it("gives a second book with the same title a unique slug", async () => {
    const a = await create({ title: `Doublon ${tag}` });
    const b = await create({ title: `Doublon ${tag}` });
    expect(a.product!.slug).toBe(`doublon-${tag}`);
    expect(b.product!.slug).toBe(`doublon-${tag}-2`);
  });

  it("rejects a duplicate ISBN, unknown category and foreign image URLs", async () => {
    const v = { format: "POCKET", language: "fr", isbn13: frIsbn, lowStockThreshold: 5, isActive: true, clearPrice: false };
    await expect(codeOf(create({ variants: [v] }))).resolves.toBe(status.ALREADY_EXISTS);
    await expect(codeOf(create({ categoryId: "nope" }))).resolves.toBe(status.INVALID_ARGUMENT);
    await expect(codeOf(create({ imageUrls: ["https://evil.example/public/products/x.webp"] }))).resolves.toBe(status.INVALID_ARGUMENT);
    await expect(codeOf(create({ imageUrls: [`${BASE}/public/categories/x.webp`] }))).resolves.toBe(status.INVALID_ARGUMENT);
    await expect(codeOf(cats.createCategory({ nameFr: "X", nameEn: "X", imageUrl: `${BASE}/public/products/x.webp`, actorId }))).resolves.toBe(
      status.INVALID_ARGUMENT,
    );
  });

  describe("ListProducts", () => {
    const list = (req: Partial<product.ListProductsRequest>) =>
      books.listProducts({ inStockOnly: false, sort: "", page: 1, pageSize: 50, includeInactive: false, ...req });
    const ids = (p: product.ProductPage) => p.items.map((i) => i.id);

    it("finds the book by title, subtitle, author (prefix, accents ignored) and ISBN", async () => {
      for (const q of [`memoires ${tag}`, `outre-tomb`, "edition integrale", `chateaub ${tag}`, frIsbn, enIsbn.slice(0, 3) + "-" + enIsbn.slice(3)])
        expect(ids(await list({ q })), q).toContain(book.id);
      expect(ids(await list({ q: `${tag} zzzznotaword` }))).toEqual([]);
      // Decomposed accents (e + U+0301) are one word.
      expect(ids(await list({ q: `mémoires ${tag}` }))).toContain(book.id);
      // unaccent() turns these into tsquery syntax ("(1)", "'"): must not become a 500.
      // The dev DB holds other books, so only assert it resolves (never INTERNAL) and, when scoped by our tag, stays within our rows.
      for (const q of ["⑴", "ʼ"]) await expect(list({ q }), q).resolves.toBeDefined();
      expect(ids(await list({ q: `${tag} ⑴ ʼ` })).every((id) => id === book.id)).toBe(true);
    });

    it("filters by category (including sub-categories), author, language, format, stock and price", async () => {
      expect(ids(await list({ category: top.slug }))).toContain(book.id); // book is in the sub-category
      expect(ids(await list({ category: sub.id }))).toContain(book.id);
      expect(ids(await list({ category: top.id, author: `Chateaubriand ${tag}` }))).toEqual([book.id]);
      const inTop = (req: Partial<product.ListProductsRequest>) => list({ category: top.id, author: `Chateaubriand ${tag}`, ...req }).then(ids);
      expect(await inTop({ language: "en", format: "HARDCOVER" })).toEqual([book.id]);
      expect(await inTop({ language: "en", format: "PAPERBACK" })).toEqual([]);
      // In stock = the matching edition has stock: the EN hardcover has none.
      expect(await inTop({ language: "en", inStockOnly: true })).toEqual([]);
      expect(await inTop({ language: "fr", inStockOnly: true })).toEqual([book.id]);
      expect(await inTop({ minPrice: 10000 })).toEqual([book.id]); // via the 12 000 override
      expect(await inTop({ maxPrice: 5000 })).toEqual([]);
    });

    it("returns facets, sorts by price and paginates", async () => {
      const page = await list({ category: top.id });
      expect(page.total).toBe(page.items.length);
      expect(page.facets!.languages.map((l) => l.value).sort()).toEqual(["en", "fr"]);
      expect(page.facets!.maxPriceXaf).toBe(12000);
      expect(page.facets!.authors).toContainEqual({ value: `Chateaubriand ${tag}`, count: 1 });
      const asc = await list({ category: top.id, sort: "price_asc" });
      expect(asc.items[0].variants.some((v) => v.priceXaf === 5000)).toBe(true);
      const p2 = await list({ category: top.id, sort: "newest", pageSize: 1, page: 2 });
      expect(p2.items).toHaveLength(1);
      expect(p2.total).toBe(page.total);
    });
  });

  it("updates price and adds an edition; the price change and deactivation are audited in the same transaction", async () => {
    const pocketIsbn = isbn();
    const fr = book.variants.find((v) => v.isbn13 === frIsbn)!;
    const r = await books.updateProduct({
      id: book.id,
      priceXaf: 6500,
      variants: [
        { id: fr.id, stockOnHand: 999, clearPrice: false }, // stock is not patchable
        { format: "POCKET", language: "fr", isbn13: pocketIsbn, lowStockThreshold: 5, isActive: true, stockOnHand: 2, clearPrice: false },
      ],
      actorId,
    });
    const after = r.product!;
    expect(after.variants).toHaveLength(3);
    // Stock untouched; omitted fields (threshold 3, format, active) unchanged.
    expect(after.variants.find((v) => v.id === fr.id)).toMatchObject({ priceXaf: 6500, stockOnHand: 4, lowStockThreshold: 3, format: "PAPERBACK", isActive: true });
    const audit = await prisma.db.catalogAuditLog.findFirstOrThrow({ where: { entityId: book.id, action: "product.price_change" } });
    expect(audit).toMatchObject({ actorId, entity: "Product", before: { priceXaf: 6000 }, after: { priceXaf: 6500 } });

    // A deactivated edition's ISBN no longer finds the book publicly; the admin list still does.
    const pocket = after.variants.find((v) => v.isbn13 === pocketIsbn)!;
    const deactivated = await books.updateProduct({ id: book.id, variants: [{ id: pocket.id, isActive: false, clearPrice: false }], actorId });
    expect(deactivated.product!.variants.find((v) => v.id === pocket.id)).toMatchObject({ isActive: false, isbn13: pocketIsbn, lowStockThreshold: 5 });
    const byIsbn = (includeInactive: boolean) =>
      books.listProducts({ q: pocketIsbn, inStockOnly: false, sort: "", page: 1, pageSize: 50, includeInactive }).then((p) => p.items.map((i) => i.id));
    expect(await byIsbn(false)).not.toContain(book.id);
    expect(await byIsbn(true)).toContain(book.id);

    await books.updateProduct({ id: book.id, isActive: false, variants: [], actorId });
    expect(await prisma.db.catalogAuditLog.count({ where: { entityId: book.id, action: "product.deactivate" } })).toBe(1);
    await expect(codeOf(books.getProduct({ idOrSlug: book.slug, includeInactive: false }))).resolves.toBe(status.NOT_FOUND);
    expect((await books.getProduct({ idOrSlug: book.slug, includeInactive: true })).isActive).toBe(false);
    expect((await books.listProducts({ category: top.id, inStockOnly: false, sort: "", page: 1, pageSize: 50, includeInactive: false })).items.map((i) => i.id)).not.toContain(book.id);
    // Admin saved views (status) apply to the admin list only; the public list ignores them.
    const byStatus = (status: string, includeInactive = true) =>
      books.listProducts({ category: top.id, status, inStockOnly: false, sort: "", page: 1, pageSize: 50, includeInactive }).then((p) => p.items.map((i) => i.id));
    expect(await byStatus("inactive")).toContain(book.id);
    expect(await byStatus("active")).not.toContain(book.id);
    expect(await byStatus("inactive", false)).not.toContain(book.id);
    await books.updateProduct({ id: book.id, isActive: true, variants: [], actorId });
    expect(await byStatus("active")).toContain(book.id);
    expect(await byStatus("inactive")).not.toContain(book.id);
  });

  it("an edition that does not belong to the book is refused and nothing is written", async () => {
    const other = (await create()).product!;
    const before = await prisma.db.catalogAuditLog.count({ where: { entityId: book.id } });
    const v = other.variants[0];
    await expect(
      codeOf(books.updateProduct({ id: book.id, priceXaf: 1, variants: [{ id: v.id, clearPrice: false }], actorId })),
    ).resolves.toBe(status.NOT_FOUND);
    expect((await books.getProduct({ idOrSlug: book.id, includeInactive: true })).priceXaf).toBe(6500);
    expect(await prisma.db.catalogAuditLog.count({ where: { entityId: book.id } })).toBe(before);
  });

  it("GetVariantsByIds and GetProductsByIds return what cart and orders need", async () => {
    const en = book.variants.find((v) => v.isbn13 === enIsbn)!;
    const { items } = await books.getVariantsByIds({ ids: [en.id, "unknown"] });
    expect(items).toEqual([
      expect.objectContaining({ productId: book.id, slug: book.slug, imageUrl: `${BASE}/public/products/2026/front.webp`, productActive: true }),
    ]);
    expect(items[0].variant).toMatchObject({ isbn13: enIsbn, priceXaf: 12000 });
    expect((await books.getProductsByIds({ ids: [book.id] })).items[0].id).toBe(book.id);
  });

  it("categories: two levels only, update audited, delete refused while in use", async () => {
    await expect(codeOf(cats.createCategory({ nameFr: "Trop", nameEn: "Deep", parentId: sub.id, actorId }))).resolves.toBe(status.INVALID_ARGUMENT);
    await expect(codeOf(cats.updateCategory({ id: top.id, parentId: sub.id, actorId }))).resolves.toBe(status.INVALID_ARGUMENT);
    const renamed = await cats.updateCategory({ id: sub.id, nameEn: `Renamed ${tag}`, actorId });
    expect(renamed).toMatchObject({ nameEn: `Renamed ${tag}`, slug: sub.slug, parentId: top.id });
    expect(await prisma.db.catalogAuditLog.count({ where: { entityId: sub.id, action: "category.update" } })).toBe(1);
    await expect(codeOf(cats.deleteCategory({ id: top.id, actorId }))).resolves.toBe(status.FAILED_PRECONDITION);
  });

  it("an edition patch changes only the fields sent; clearPrice goes back to the base price (audited)", async () => {
    const en = book.variants.find((v) => v.isbn13 === enIsbn)!; // override 12 000, threshold 2, active
    const priceChanges = () => prisma.db.catalogAuditLog.count({ where: { entityId: book.id, action: "product.price_change" } });
    const n = await priceChanges();
    const edition = async (patch: Omit<product.VariantInput, "id" | "clearPrice">, clearPrice = false) =>
      (await books.updateProduct({ id: book.id, variants: [{ id: en.id, ...patch, clearPrice }], actorId })).product!.variants.find((v) => v.id === en.id)!;

    expect(await edition({ lowStockThreshold: 7 })).toMatchObject({ lowStockThreshold: 7, priceOverrideXaf: 12000, priceXaf: 12000, isActive: true, format: "HARDCOVER" });
    expect(await priceChanges()).toBe(n); // no price change, no price audit row
    expect(await edition({}, true)).toMatchObject({ priceOverrideXaf: undefined, priceXaf: 6500, lowStockThreshold: 7, isActive: true });
    expect(await priceChanges()).toBe(n + 1);
  });
});
