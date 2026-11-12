import { Controller, Get, Header, Inject, type OnModuleInit } from "@nestjs/common";
import type { ClientGrpc } from "@nestjs/microservices";
import { product } from "@repo/proto";
import { firstValueFrom } from "rxjs";
import { Public } from "./auth.guard";

@Public()
@Controller()
export class CatalogController implements OnModuleInit {
  private products!: product.ProductServiceClient;

  constructor(@Inject("product") private readonly client: ClientGrpc) {}

  onModuleInit() {
    this.products = this.client.getService<product.ProductServiceClient>(product.PRODUCT_SERVICE_NAME);
  }

  @Get("categories")
  @Header("Cache-Control", "public, max-age=60")
  async listCategories() {
    return firstValueFrom(this.products.listCategories({}));
  }
}
