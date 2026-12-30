import { Body, Controller, createParamDecorator, type ExecutionContext, Get, Header, HttpCode, Inject, NotFoundException, Param, Post, Query } from "@nestjs/common";
import type { ClientGrpc } from "@nestjs/microservices";
import {
  adjustStockSchema,
  asLocale,
  IMPORT_COLUMNS,
  IMPORT_MAX_BYTES,
  importReportKey,
  inventoryQuerySchema,
  listImportsQuerySchema,
  type Locale,
  movementsQuerySchema,
  signImportSchema,
  startImportSchema,
  type z,
} from "@repo/contracts";
import { createStorage, type Storage } from "@repo/storage";
import { firstValueFrom } from "rxjs";
import { type AuthedUser, CurrentUser, type HttpReq, readCookie, Roles } from "./auth.guard";
import { ProductClient } from "./catalog.controller";
import { ZodPipe } from "./zod.pipe";

/** BOM so Excel opens the UTF-8 file with accents intact; ";" in French, the separator French Excel expects. */
export const importTemplate = (locale: Locale) => `\uFEFF${IMPORT_COLUMNS.join(locale === "fr" ? ";" : ",")}\r\n`;
const REPORT_FILENAME: Record<Locale, string> = { fr: "rapport-erreurs-import.csv", en: "import-error-report.csv" };
const REPORT_TTL = 300; // R7: import reports are read through a 5-minute presigned GET
/** The admin's UI language (F01): the NEXT_LOCALE cookie the web app's locale switcher sets; FR when absent. */
const UiLocale = createParamDecorator((_: unknown, ctx: ExecutionContext) => asLocale(readCookie(ctx.switchToHttp().getRequest<HttpReq>(), "NEXT_LOCALE")));

/** Inventory and bulk import for the admin (Phase 3). The acting user id always comes from the JWT. */
@Roles("ADMIN", "INVENTORY_MANAGER")
@Controller("admin")
export class AdminInventoryController extends ProductClient {
  private storage?: Storage;

  constructor(@Inject("product") client: ClientGrpc) {
    super(client);
  }

  private get s3() {
    return (this.storage ??= createStorage());
  }

  /** Restock / adjust one edition. Returns the slug the storefront must revalidate. */
  @Post("variants/:id/stock")
  async adjustStock(@CurrentUser() actor: AuthedUser, @Param("id") id: string, @Body(new ZodPipe(adjustStockSchema)) b: z.output<typeof adjustStockSchema>) {
    const r = await firstValueFrom(this.products.adjustStock({ ...b, variantId: id, actorId: actor.id }));
    return { variant: r.variant, delta: r.delta, revalidate: { productSlug: r.productSlug } };
  }

  @Get("variants/:id/movements")
  listMovements(@Param("id") id: string, @Query(new ZodPipe(movementsQuerySchema)) q: z.output<typeof movementsQuerySchema>) {
    return firstValueFrom(this.products.listStockMovements({ ...q, variantId: id }));
  }

  @Get("inventory")
  listInventory(@Query(new ZodPipe(inventoryQuerySchema)) q: z.output<typeof inventoryQuerySchema>) {
    return firstValueFrom(this.products.listInventory(q));
  }

  @Get("imports/template")
  @Header("Content-Type", "text/csv; charset=utf-8")
  @Header("Content-Disposition", 'attachment; filename="book-import-template.csv"')
  template(@UiLocale() locale: Locale) {
    return importTemplate(locale);
  }

  /** Presigned POST into private/imports/ (CSV or JSON, at most 20 MB, enforced by S3). Send `key` as fileKey. */
  @Post("imports/sign")
  async signImport(@Body(new ZodPipe(signImportSchema)) b: z.output<typeof signImportSchema>) {
    const { url, fields, key } = await this.s3.presignUpload("private/imports", b.contentType);
    return { url, fields, key, maxBytes: IMPORT_MAX_BYTES };
  }

  /** Queues the import (or dry run) and returns the job at once: poll GET imports/:id. */
  @Post("imports")
  @HttpCode(202)
  startImport(@CurrentUser() actor: AuthedUser, @Body(new ZodPipe(startImportSchema)) b: z.output<typeof startImportSchema>) {
    return firstValueFrom(this.products.startBulkImport({ ...b, actorId: actor.id }));
  }

  @Get("imports")
  listImports(@UiLocale() locale: Locale, @Query(new ZodPipe(listImportsQuerySchema)) q: z.output<typeof listImportsQuerySchema>) {
    return firstValueFrom(this.products.listBulkImportJobs({ ...q, locale }));
  }

  /** Row errors come back in the admin's UI language. */
  @Get("imports/:id")
  getImport(@UiLocale() locale: Locale, @Param("id") id: string) {
    return firstValueFrom(this.products.getBulkImportJob({ id, locale }));
  }

  /** The error report (row, isbn13, error) in the admin's UI language, through a 5-minute presigned GET. */
  @Get("imports/:id/report")
  async importReport(@UiLocale() locale: Locale, @Param("id") id: string) {
    const job = await firstValueFrom(this.products.getBulkImportJob({ id, locale }));
    const key = job.errorReportKey;
    if (!key?.startsWith("private/import-reports/")) throw new NotFoundException("This import has no error report");
    return { url: await this.s3.presignDownload(importReportKey(key, locale), REPORT_TTL, REPORT_FILENAME[locale]), expiresIn: REPORT_TTL };
  }
}
