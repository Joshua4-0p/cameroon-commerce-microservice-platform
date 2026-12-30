// Stock adjustments, movement history, low-stock outbox and the inventory list, against the dev DB (CI: a Neon branch).
// Every row carries a random tag and is deleted afterwards.
import { status } from "@grpc/grpc-js";
import { RpcException } from "@nestjs/microservices";
import { product } from "@repo/proto";
import { PrismaService } from "@repo/service-kit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CategoryController } from "./category.controller";
import { lowStockEvent, stockStatus } from "./common";
import { InventoryController } from "./inventory.controller";
import { ProductController } from "./product.controller";

const tag = `t${Math.random().toString(36).slice(2, 8)}`;
const actorId = "00000000-0000-7000-8000-000000000002";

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

describe("low-stock rule", () => {
  const v = (onHand: number, reserved = 0) => ({ stockOnHand: onHand, stockReserved: reserved, lowStockThreshold: 5 });
  const ids = { id: "v", productId: "p", isbn13: "x", title: "T" };
  it("status: out at 0 available, low at or under the threshold, else in", () => {
    expect([stockStatus(v(0)), stockStatus(v(5, 5)), stockStatus(v(5)), stockStatus(v(6, 1)), stockStatus(v(6))]).toEqual(["out", "out", "low", "low", "in"]);
  });
  it("an event only when the level gets worse", () => {
    expect(lowStockEvent(v(6), { ...v(5), ...ids })?.type).toBe("stock.low");
    expect(lowStockEvent(v(5), { ...v(4), ...ids })).toBeUndefined();
    expect(lowStockEvent(v(4), { ...v(0), ...ids })?.type).toBe("stock.out");
    expect(lowStockEvent(v(9), { ...v(0), ...ids })?.type).toBe("stock.out");
    expect(lowStockEvent(v(0), { ...v(2), ...ids })).toBeUndefined();
    expect(lowStockEvent(v(0), { ...v(9), ...ids })).toBeUndefined();
  });
  it("a new edition (no before) raises one when it starts at/under its threshold or at 0", () => {
    expect(lowStockEvent(null, { ...v(9), ...ids })).toBeUndefined();
    expect(lowStockEvent(null, { ...v(5), ...ids })?.type).toBe("stock.low");
    expect(lowStockEvent(null, { ...v(0), ...ids })?.type).toBe("stock.out");
  });
  it("a threshold raised over the available copies is worse; lowering it is not", () => {
    expect(lowStockEvent(v(8), { ...v(8), lowStockThreshold: 10, ...ids })?.type).toBe("stock.low");
    expect(lowStockEvent({ ...v(8), lowStockThreshold: 10 }, { ...v(8), ...ids })).toBeUndefined();
  });
});

const prisma = new PrismaService();
const inv = new InventoryController(prisma);
const books = new ProductController(prisma);
const cats = new CategoryController(prisma);
const productIds: string[] = [];
let categoryId = "";

afterAll(async () => {
  if (!process.env.DATABASE_URL) return;
  const variants = (await prisma.db.productVariant.findMany({ where: { productId: { in: productIds } }, select: { id: true } })).map((v) => v.id);
  await prisma.db.catalogOutboxEvent.deleteMany({ where: { aggregateId: { in: variants } } });
  await prisma.db.stockMovement.deleteMany({ where: { variantId: { in: variants } } });
  await prisma.db.catalogAuditLog.deleteMany({ where: { entityId: { in: [...variants, ...productIds, categoryId] } } });
  await prisma.db.product.deleteMany({ where: { id: { in: productIds } } });
  if (categoryId) await prisma.db.category.delete({ where: { id: categoryId } });
  await prisma.onModuleDestroy();
});

describe.skipIf(!process.env.DATABASE_URL)("inventory against the database", () => {
  /** A book with one edition holding `onHand` copies (threshold 5). */
  const edition = async (onHand: number, title = `Stock ${tag}`) => {
    const r = await books.createProduct({
      categoryId,
      title,
      authors: ["Inventaire Test"],
      description: "",
      priceXaf: 3000,
      imageUrls: [],
      isActive: true,
      variants: [{ format: "PAPERBACK", language: "fr", isbn13: isbn(), lowStockThreshold: 5, isActive: true, stockOnHand: onHand, clearPrice: false }],
      actorId,
    });
    productIds.push(r.product!.id);
    return { ...r.product!.variants[0], slug: r.product!.slug };
  };
  const adjust = (variantId: string, body: Partial<product.AdjustStockRequest>) => inv.adjustStock({ variantId, reason: "RESTOCK", actorId, ...body });
  const onHand = async (id: string) => (await prisma.db.productVariant.findUniqueOrThrow({ where: { id } })).stockOnHand;
  const movements = (variantId: string) => prisma.db.stockMovement.findMany({ where: { variantId }, orderBy: { createdAt: "asc" } });

  beforeAll(async () => {
    categoryId = (await cats.createCategory({ nameFr: `Inventaire ${tag}`, nameEn: `Inventory ${tag}`, actorId })).id;
  });

  it("restock adds copies and writes one movement and one audit row in the same transaction; returns the slug", async () => {
    const v = await edition(2);
    const r = await adjust(v.id, { delta: 8, note: "Livraison Hachette" });
    expect(r).toMatchObject({ delta: 8, productSlug: v.slug, variant: { id: v.id, stockOnHand: 10, stockAvailable: 10 } });
    const [, m] = await movements(v.id); // [INITIAL 2, RESTOCK 8]
    expect(m).toMatchObject({ delta: 8, reason: "RESTOCK", note: "Livraison Hachette", actorId });
    const audit = await prisma.db.catalogAuditLog.findFirst({ where: { entityId: v.id, action: "stock.adjust" } });
    expect(audit).toMatchObject({ actorId, entity: "ProductVariant", before: { stockOnHand: 2, stockReserved: 0 }, after: { stockOnHand: 10, delta: 8, reason: "RESTOCK" } });
  });

  it("never goes below reserved copies or below 0, and a refused change writes nothing", async () => {
    const v = await edition(10);
    await prisma.db.productVariant.update({ where: { id: v.id }, data: { stockReserved: 4 } }); // as if 4 copies were reserved
    expect(await codeOf(adjust(v.id, { reason: "DAMAGE", delta: -7 }))).toBe(status.FAILED_PRECONDITION);
    expect(await codeOf(adjust(v.id, { reason: "CORRECTION", newOnHand: 3 }))).toBe(status.FAILED_PRECONDITION);
    expect(await onHand(v.id)).toBe(10);
    expect(await movements(v.id)).toHaveLength(1);
    expect((await adjust(v.id, { reason: "DAMAGE", delta: -6 })).variant).toMatchObject({ stockOnHand: 4, stockAvailable: 0 });

    await prisma.db.productVariant.update({ where: { id: v.id }, data: { stockReserved: 0 } });
    expect(await codeOf(adjust(v.id, { reason: "DAMAGE", delta: -5 }))).toBe(status.FAILED_PRECONDITION);
    const count = await adjust(v.id, { reason: "CORRECTION", newOnHand: 0, note: "Inventaire annuel" });
    expect(count).toMatchObject({ delta: -4, variant: { stockOnHand: 0 } });
    expect((await movements(v.id)).at(-1)).toMatchObject({ delta: -4, reason: "CORRECTION" });
    // A count equal to the current stock is a no-op: no movement.
    expect((await adjust(v.id, { reason: "CORRECTION", newOnHand: 0 })).delta).toBe(0);
    expect(await movements(v.id)).toHaveLength(3);
  });

  it("rejects bad bodies and unknown editions", async () => {
    const v = await edition(1);
    expect(await codeOf(adjust(v.id, { reason: "RESTOCK", delta: -1 }))).toBe(status.INVALID_ARGUMENT);
    expect(await codeOf(adjust(v.id, { reason: "SALE", delta: -1 }))).toBe(status.INVALID_ARGUMENT);
    expect(await codeOf(adjust(v.id, { reason: "RESTOCK", delta: 1, actorId: "" }))).toBe(status.INVALID_ARGUMENT);
    expect(await codeOf(adjust("00000000-0000-7000-8000-00000000dead", { delta: 1 }))).toBe(status.NOT_FOUND);
  });

  it("concurrent adjustments never lose an update", async () => {
    const v = await edition(0);
    await Promise.all(Array.from({ length: 8 }, () => adjust(v.id, { delta: 1 })));
    expect(await onHand(v.id)).toBe(8);
    expect((await movements(v.id)).map((m) => m.delta)).toEqual(Array(8).fill(1));

    // 3 copies, 6 parallel "remove one": exactly 3 succeed and stock ends at 0, never negative.
    await adjust(v.id, { reason: "CORRECTION", newOnHand: 3 });
    const results = await Promise.all(Array.from({ length: 6 }, () => codeOf(adjust(v.id, { reason: "DAMAGE", delta: -1 }))));
    expect(results.filter((r) => r === "resolved")).toHaveLength(3);
    expect(results.filter((r) => r === status.FAILED_PRECONDITION)).toHaveLength(3);
    expect(await onHand(v.id)).toBe(0);
  });

  it("writes a stock.low / stock.out outbox row only when the level gets worse", async () => {
    const v = await edition(10);
    const steps: Partial<product.AdjustStockRequest>[] = [
      { reason: "DAMAGE", delta: -4 }, // 6: in stock
      { reason: "DAMAGE", delta: -1 }, // 5: low -> stock.low
      { reason: "DAMAGE", delta: -1 }, // 4: still low, nothing
      { reason: "CORRECTION", newOnHand: 0 }, // 0: out -> stock.out
      { reason: "RESTOCK", delta: 10 }, // 10: back in stock, nothing
      { reason: "DAMAGE", delta: -8 }, // 2: low -> stock.low
    ];
    for (const s of steps) await adjust(v.id, s);
    const events = await prisma.db.catalogOutboxEvent.findMany({ where: { aggregateId: v.id }, orderBy: { createdAt: "asc" } });
    expect(events.map((e) => e.type)).toEqual(["stock.low", "stock.out", "stock.low"]);
    expect(events[0]).toMatchObject({ publishedAt: null, payload: { variantId: v.id, isbn13: v.isbn13, title: `Stock ${tag}`, available: 5, lowStockThreshold: 5 } });
  });

  it("the book form raises the same alerts: an edition created at/under its threshold or at 0, a threshold raised over the stock", async () => {
    const ed = (format: string, stockOnHand?: number, language = "fr") =>
      ({ format, language, isbn13: isbn(), lowStockThreshold: 5, isActive: true, stockOnHand, clearPrice: false }) as product.VariantInput;
    const r = await books.createProduct({
      categoryId,
      title: `Alerte ${tag}`,
      authors: ["Inventaire Test"],
      description: "",
      priceXaf: 3000,
      imageUrls: [],
      isActive: true,
      variants: [ed("PAPERBACK", 2), ed("HARDCOVER"), ed("POCKET", 10)], // 2 <= 5: low; no opening stock: out; 10: fine
      actorId,
    });
    const book = r.product!;
    productIds.push(book.id);
    const id = (format: string) => book.variants.find((v) => v.format === format)!.id;
    const types = async (variantId: string) =>
      (await prisma.db.catalogOutboxEvent.findMany({ where: { aggregateId: variantId }, orderBy: { createdAt: "asc" } })).map((e) => e.type);
    expect([await types(id("PAPERBACK")), await types(id("HARDCOVER")), await types(id("POCKET"))]).toEqual([["stock.low"], ["stock.out"], []]);

    const patch = (variants: product.VariantInput[]) => books.updateProduct({ id: book.id, variants, actorId });
    await patch([{ id: id("POCKET"), lowStockThreshold: 12, clearPrice: false }]); // 10 copies, threshold 12: low
    await patch([{ id: id("POCKET"), lowStockThreshold: 15, clearPrice: false }]); // already low: nothing more
    await patch([{ id: id("POCKET"), lowStockThreshold: 3, clearPrice: false }]); // back in stock: nothing
    expect(await types(id("POCKET"))).toEqual(["stock.low"]);
    const added = await patch([ed("PAPERBACK", 1, "en")]); // a new edition through the form, 1 copy: low
    expect(await types(added.product!.variants.find((v) => v.language === "en")!.id)).toEqual(["stock.low"]);
  });

  it("movement history: newest first, paginated", async () => {
    const v = await edition(1);
    for (const delta of [1, 2, 3]) await adjust(v.id, { delta });
    const p1 = await inv.listStockMovements({ variantId: v.id, page: 1, pageSize: 2 });
    expect(p1).toMatchObject({ total: 4, page: 1, pageSize: 2 });
    expect(p1.items.map((m) => [m.delta, m.reason])).toEqual([
      [3, "RESTOCK"],
      [2, "RESTOCK"],
    ]);
    const p2 = await inv.listStockMovements({ variantId: v.id, page: 2, pageSize: 2 });
    expect(p2.items.map((m) => [m.delta, m.reason])).toEqual([
      [1, "RESTOCK"],
      [1, "INITIAL"],
    ]);
  });

  it("inventory list: one row per edition, search by title or ISBN, filter by badge", async () => {
    const low = await edition(3, `Grille ${tag} basse`);
    const out = await edition(0, `Grille ${tag} vide`);
    const ok = await edition(40, `Grille ${tag} pleine`);
    const page = await inv.listInventory({ q: `grille ${tag}`, page: 1, pageSize: 50 });
    expect(page.total).toBe(3);
    expect(page.items.map((r) => [r.variantId, r.status, r.stockAvailable])).toEqual([
      [low.id, "low", 3],
      [ok.id, "in", 40],
      [out.id, "out", 0],
    ]);
    expect(page.items[0]).toMatchObject({ title: `Grille ${tag} basse`, format: "PAPERBACK", language: "fr", isbn13: low.isbn13, lowStockThreshold: 5, isActive: true, productActive: true });
    expect((await inv.listInventory({ q: `grille ${tag}`, status: "out", page: 1, pageSize: 50 })).items.map((r) => r.variantId)).toEqual([out.id]);
    expect((await inv.listInventory({ q: `grille ${tag}`, status: "low", page: 1, pageSize: 50 })).items.map((r) => r.variantId)).toEqual([low.id]);
    expect((await inv.listInventory({ q: ok.isbn13.slice(0, 12), page: 1, pageSize: 50 })).items.map((r) => r.variantId)).toContain(ok.id);
    expect(await codeOf(inv.listInventory({ status: "missing", page: 1, pageSize: 50 }))).toBe(status.INVALID_ARGUMENT);
  });
});
