import { Controller } from "@nestjs/common";
import { GrpcMethod } from "@nestjs/microservices";
import { status } from "@grpc/grpc-js";
import type { Category as DbCategory } from "@repo/database";
import { createCategorySchema, updateCategorySchema } from "@repo/contracts";
import { product } from "@repo/proto";
import { PrismaService } from "@repo/service-kit";
import { assertImageUrls, mapDbError, nextSlug, parse, requireActor, rpcError, slugify, type Tx, writeAudit } from "./common";

export const toCategory = (c: DbCategory): product.Category => ({
  id: c.id,
  nameFr: c.nameFr,
  nameEn: c.nameEn,
  slug: c.slug,
  parentId: c.parentId ?? undefined,
  imageUrl: c.imageUrl ?? undefined,
  sortOrder: c.sortOrder,
});

/** The tree has two levels (§11.8): a parent must itself be top-level, and a category with children cannot get a parent. */
async function assertParent(tx: Tx, parentId: string, selfId?: string) {
  if (parentId === selfId) throw rpcError(status.INVALID_ARGUMENT, "A category cannot be its own parent", { fields: { parentId: "PARENT_SELF" } });
  const parent = await tx.category.findUnique({ where: { id: parentId } });
  if (!parent) throw rpcError(status.INVALID_ARGUMENT, "Unknown parent category", { fields: { parentId: "PARENT_UNKNOWN" } });
  if (parent.parentId) throw rpcError(status.INVALID_ARGUMENT, "Categories have two levels: the parent must be a top-level category", { fields: { parentId: "PARENT_NOT_TOP_LEVEL" } });
  if (selfId && (await tx.category.count({ where: { parentId: selfId } })))
    throw rpcError(status.FAILED_PRECONDITION, "This category has sub-categories, so it must stay top-level", { error: "HAS_SUBCATEGORIES" });
}

export const uniqueCategorySlug = async (tx: Tx, name: string) => {
  const base = slugify(name) || "categorie";
  const taken = await tx.category.findMany({ where: { slug: { startsWith: base } }, select: { slug: true } });
  return nextSlug(
    base,
    taken.map((t) => t.slug),
  );
};

// Callers (the gateway) check the staff role; every mutation is audited in its own transaction (F24).
@Controller()
export class CategoryController
  implements Pick<product.ProductServiceController, "createCategory" | "updateCategory" | "deleteCategory" | "listCategories">
{
  constructor(private readonly prisma: PrismaService) {}

  @GrpcMethod(product.PRODUCT_SERVICE_NAME)
  async createCategory(req: product.CreateCategoryRequest): Promise<product.Category> {
    requireActor(req.actorId);
    const input = parse(createCategorySchema, { ...req, actorId: undefined });
    assertImageUrls([input.imageUrl], "public/categories");
    try {
      return toCategory(
        await this.prisma.db.$transaction(async (tx) => {
          if (input.parentId) await assertParent(tx, input.parentId);
          const created = await tx.category.create({
            data: { ...input, slug: await uniqueCategorySlug(tx, input.nameFr) },
          });
          await writeAudit(tx, { actorId: req.actorId, action: "category.create", entity: "Category", entityId: created.id, after: created });
          return created;
        }),
      );
    } catch (e) {
      mapDbError(e, "A category with this slug was just created; try again");
    }
  }

  @GrpcMethod(product.PRODUCT_SERVICE_NAME)
  async updateCategory(req: product.UpdateCategoryRequest): Promise<product.Category> {
    requireActor(req.actorId);
    // "" clears parent / image (proto has no null).
    const input = parse(updateCategorySchema, {
      nameFr: req.nameFr,
      nameEn: req.nameEn,
      parentId: req.parentId === "" ? null : req.parentId,
      imageUrl: req.imageUrl === "" ? null : req.imageUrl,
      sortOrder: req.sortOrder,
    });
    assertImageUrls([input.imageUrl], "public/categories");
    return toCategory(
      await this.prisma.db.$transaction(async (tx) => {
        const before = await tx.category.findUnique({ where: { id: req.id } });
        if (!before) throw rpcError(status.NOT_FOUND, "Category not found");
        if (input.parentId) await assertParent(tx, input.parentId, req.id);
        const after = await tx.category.update({ where: { id: req.id }, data: input });
        await writeAudit(tx, { actorId: req.actorId, action: "category.update", entity: "Category", entityId: req.id, before, after });
        return after;
      }),
    );
  }

  @GrpcMethod(product.PRODUCT_SERVICE_NAME)
  async deleteCategory(req: product.DeleteCategoryRequest): Promise<product.Empty> {
    requireActor(req.actorId);
    await this.prisma.db.$transaction(async (tx) => {
      const before = await tx.category.findUnique({ where: { id: req.id }, include: { _count: { select: { children: true, products: true } } } });
      if (!before) throw rpcError(status.NOT_FOUND, "Category not found");
      if (before._count.children || before._count.products)
        throw rpcError(status.FAILED_PRECONDITION, "Move its books and sub-categories elsewhere before deleting this category", { error: "CATEGORY_NOT_EMPTY" });
      await tx.category.delete({ where: { id: req.id } });
      await writeAudit(tx, { actorId: req.actorId, action: "category.delete", entity: "Category", entityId: req.id, before: { ...before, _count: undefined } });
    });
    return {};
  }

  /** Flat list ordered by sortOrder; clients build the tree from parentId. */
  @GrpcMethod(product.PRODUCT_SERVICE_NAME)
  async listCategories(): Promise<product.CategoryList> {
    const rows = await this.prisma.db.category.findMany({ orderBy: [{ sortOrder: "asc" }, { nameFr: "asc" }] });
    return { items: rows.map(toCategory) };
  }
}
