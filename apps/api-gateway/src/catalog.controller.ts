import { Body, Controller, Delete, Get, Header, HttpCode, Inject, type OnModuleInit, Param, Patch, Post, Query } from "@nestjs/common";
import type { ClientGrpc } from "@nestjs/microservices";
import {
  createCategorySchema,
  createProductSchema,
  IMAGE_UPLOAD_FOLDERS,
  listProductsQuerySchema,
  signUploadSchema,
  updateCategorySchema,
  updateProductSchema,
  type z,
} from "@repo/contracts";
import { product } from "@repo/proto";
import { createStorage, type Storage } from "@repo/storage";
import { firstValueFrom } from "rxjs";
import { type AuthedUser, CurrentUser, Public, Roles } from "./auth.guard";
import { ZodPipe } from "./zod.pipe";

// Catalog pages are cached briefly by browsers/CDN; the storefront revalidates on admin edits (Cache Components).
const PUBLIC_CACHE = "public, max-age=60, stale-while-revalidate=300";

type ListQuery = z.output<typeof listProductsQuerySchema>;
type VariantBody =
  | z.output<typeof createProductSchema>["variants"][number]
  | NonNullable<z.output<typeof updateProductSchema>["variants"]>[number];

const toListRequest = (q: ListQuery, includeInactive: boolean): product.ListProductsRequest => ({
  ...q,
  inStockOnly: q.inStock ?? false,
  sort: q.sort ?? "",
  includeInactive,
});
// REST null (clear / base price) -> proto: absent on create; "" or 0 on update (see product.proto).
// Edition price: null -> clear_price (base price), absent -> absent (unchanged on a patch).
const toVariantInput = (v: VariantBody): product.VariantInput => ({ ...v, priceXaf: v.priceXaf ?? undefined, clearPrice: v.priceXaf === null });
const mutation = (m: product.ProductMutation) => ({
  product: m.product,
  revalidate: { productSlug: m.product!.slug, categorySlugs: m.categorySlugs },
});

export abstract class ProductClient implements OnModuleInit {
  protected products!: product.ProductServiceClient;

  constructor(private readonly client: ClientGrpc) {}

  onModuleInit() {
    this.products = this.client.getService<product.ProductServiceClient>(product.PRODUCT_SERVICE_NAME);
  }
}

/**
 * The public catalogue shows availability, not the shop's stock counts (A-M7): on-hand and reserved copies would give
 * away sales velocity and restock dates. lowStockThreshold stays (the storefront's "only N left" label needs it).
 */
export const publicProduct = <P extends { variants: { stockOnHand: number; stockReserved: number }[] }>(p: P) => ({
  ...p,
  variants: p.variants.map(({ stockOnHand: _onHand, stockReserved: _reserved, ...v }) => v),
});

@Public()
@Controller()
export class CatalogController extends ProductClient {
  constructor(@Inject("product") client: ClientGrpc) {
    super(client);
  }

  @Get("categories")
  @Header("Cache-Control", PUBLIC_CACHE)
  listCategories() {
    return firstValueFrom(this.products.listCategories({}));
  }

  @Get("products")
  @Header("Cache-Control", PUBLIC_CACHE)
  async listProducts(@Query(new ZodPipe(listProductsQuerySchema)) q: ListQuery) {
    const page = await firstValueFrom(this.products.listProducts(toListRequest(q, false)));
    return { ...page, items: page.items.map(publicProduct) };
  }

  @Get("products/:slug")
  @Header("Cache-Control", PUBLIC_CACHE)
  async getProduct(@Param("slug") slug: string) {
    return publicProduct(await firstValueFrom(this.products.getProduct({ idOrSlug: slug, includeInactive: false })));
  }
}

/** Books, categories and image uploads for the admin (§11.6). The acting user id always comes from the JWT. */
@Roles("ADMIN", "INVENTORY_MANAGER")
@Controller("admin")
export class AdminCatalogController extends ProductClient {
  private storage?: Storage;

  constructor(@Inject("product") client: ClientGrpc) {
    super(client);
  }

  @Post("categories")
  createCategory(@CurrentUser() actor: AuthedUser, @Body(new ZodPipe(createCategorySchema)) b: z.output<typeof createCategorySchema>) {
    return firstValueFrom(
      this.products.createCategory({ ...b, parentId: b.parentId ?? undefined, imageUrl: b.imageUrl ?? undefined, actorId: actor.id }),
    );
  }

  @Patch("categories/:id")
  updateCategory(
    @CurrentUser() actor: AuthedUser,
    @Param("id") id: string,
    @Body(new ZodPipe(updateCategorySchema)) b: z.output<typeof updateCategorySchema>,
  ) {
    const clear = (v: string | null | undefined) => (v === null ? "" : v);
    return firstValueFrom(
      this.products.updateCategory({ ...b, id, parentId: clear(b.parentId), imageUrl: clear(b.imageUrl), actorId: actor.id }),
    );
  }

  @Delete("categories/:id")
  @HttpCode(204)
  async deleteCategory(@CurrentUser() actor: AuthedUser, @Param("id") id: string) {
    await firstValueFrom(this.products.deleteCategory({ id, actorId: actor.id }));
  }

  /** Admin book list: inactive books and editions included. */
  @Get("products")
  listProducts(@Query(new ZodPipe(listProductsQuerySchema)) q: ListQuery) {
    return firstValueFrom(this.products.listProducts(toListRequest(q, true)));
  }

  @Get("products/:id")
  getProduct(@Param("id") id: string) {
    return firstValueFrom(this.products.getProduct({ idOrSlug: id, includeInactive: true }));
  }

  @Post("products")
  async createProduct(@CurrentUser() actor: AuthedUser, @Body(new ZodPipe(createProductSchema)) b: z.output<typeof createProductSchema>) {
    const m = await firstValueFrom(
      this.products.createProduct({
        ...b,
        subtitle: b.subtitle ?? undefined,
        publisher: b.publisher ?? undefined,
        publishedYear: b.publishedYear ?? undefined,
        pageCount: b.pageCount ?? undefined,
        variants: b.variants.map(toVariantInput),
        actorId: actor.id,
      }),
    );
    return mutation(m);
  }

  @Patch("products/:id")
  async updateProduct(
    @CurrentUser() actor: AuthedUser,
    @Param("id") id: string,
    @Body(new ZodPipe(updateProductSchema)) b: z.output<typeof updateProductSchema>,
  ) {
    const m = await firstValueFrom(
      this.products.updateProduct({
        ...b,
        id,
        subtitle: b.subtitle === null ? "" : b.subtitle,
        publisher: b.publisher === null ? "" : b.publisher,
        publishedYear: b.publishedYear === null ? 0 : b.publishedYear,
        pageCount: b.pageCount === null ? 0 : b.pageCount,
        authors: b.authors && { values: b.authors },
        imageUrls: b.imageUrls && { values: b.imageUrls },
        variants: (b.variants ?? []).map(toVariantInput),
        actorId: actor.id,
      }),
    );
    return mutation(m);
  }

  /**
   * Presigned POST straight to S3 (R7): S3 enforces the content type and the folder's size limit.
   * The browser uploads, then stores `publicUrl` on the book or category.
   */
  @Post("uploads/sign")
  async signUpload(@Body(new ZodPipe(signUploadSchema)) b: z.output<typeof signUploadSchema>) {
    this.storage ??= createStorage();
    const { url, fields, key, publicUrl } = await this.storage.presignUpload(b.folder, b.contentType);
    return { url, fields, key, publicUrl, maxBytes: IMAGE_UPLOAD_FOLDERS[b.folder].maxBytes };
  }
}
