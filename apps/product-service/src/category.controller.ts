import { Controller } from "@nestjs/common";
import { GrpcMethod, RpcException } from "@nestjs/microservices";
import { status } from "@grpc/grpc-js";
import { Prisma } from "@repo/database";
import { product } from "@repo/proto";
import { PrismaService } from "@repo/service-kit";

/** "Électronique & Maison" -> "electronique-maison" (French accents are common here). */
export const slugify = (name: string) =>
  name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

const toCategory = (c: { id: string; name: string; slug: string; parentId: string | null; imageUrl: string | null }): product.Category => ({
  id: c.id,
  name: c.name,
  slug: c.slug,
  parentId: c.parentId ?? undefined,
  imageUrl: c.imageUrl ?? undefined,
});

// Implements the category half of ProductService; other RPCs return UNIMPLEMENTED until their phase.
// (Per-method @GrpcMethod: ts-proto's class decorator requires every RPC to be implemented.)
@Controller()
export class CategoryController implements Pick<product.ProductServiceController, "createCategory" | "listCategories"> {
  constructor(private readonly prisma: PrismaService) {}

  @GrpcMethod(product.PRODUCT_SERVICE_NAME)
  async createCategory(req: product.CreateCategoryRequest): Promise<product.Category> {
    const name = req.name?.trim();
    const slug = name ? slugify(name) : "";
    if (!slug) throw new RpcException({ code: status.INVALID_ARGUMENT, message: "name is required" });
    try {
      return toCategory(
        await this.prisma.db.category.create({ data: { name, slug, parentId: req.parentId, imageUrl: req.imageUrl } }),
      );
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002")
        throw new RpcException({ code: status.ALREADY_EXISTS, message: `category "${slug}" already exists` });
      throw e;
    }
  }

  @GrpcMethod(product.PRODUCT_SERVICE_NAME)
  async listCategories(): Promise<product.CategoryList> {
    const rows = await this.prisma.db.category.findMany({ orderBy: [{ sortOrder: "asc" }, { name: "asc" }] });
    return { items: rows.map(toCategory) };
  }
}
