import { Controller } from "@nestjs/common";
import { GrpcMethod } from "@nestjs/microservices";
import { status } from "@grpc/grpc-js";
import type { BulkImportJob } from "@repo/database";
import {
  asLocale,
  importErrorText,
  importIssueMessage,
  type ImportRowIssues,
  listImportsQuerySchema,
  type Locale,
  outboxEvent,
  startImportSchema,
} from "@repo/contracts";
import { product } from "@repo/proto";
import { PrismaService } from "@repo/service-kit";
import { parse, requireActor, rpcError } from "./common";

/** The job for the API, its row errors rendered in `locale` (they are stored as codes). */
export const toJob = (j: BulkImportJob, locale: Locale = "fr"): product.BulkImportJob => ({
  id: j.id,
  status: j.status,
  categoryId: j.categoryId,
  fileKey: j.fileKey,
  dryRun: j.dryRun,
  totalRows: j.totalRows,
  validRows: j.validRows,
  failedRows: j.failedRows,
  processedRows: j.processedRows,
  createdRows: j.createdRows,
  updatedRows: j.updatedRows,
  stockChangedRows: j.stockChangedRows,
  progress: j.status === "DONE" ? 100 : j.status === "IMPORTING" && j.validRows ? Math.floor((j.processedRows * 100) / j.validRows) : 0,
  summary: { created: j.createdRows, restocked: j.stockChangedRows, unchanged: j.updatedRows - j.stockChangedRows, rejected: j.failedRows },
  // `error` fallback: jobs stored before the codes (dev data from the first Phase 3 build) kept an English string.
  errorsPreview: (j.errorsPreview as unknown as (ImportRowIssues & { error?: string })[]).map(({ row, isbn13, issues = [], error = "" }) => ({
    row,
    isbn13,
    error: issues.length ? importErrorText(issues, locale) : error,
    issues: issues.map((i) => ({ column: i.column, code: i.code, message: importIssueMessage(i, locale) })),
  })),
  errorReportKey: j.errorReportKey ?? undefined,
  error: j.error ?? undefined,
  actorId: j.actorId,
  createdAt: j.createdAt.toISOString(),
  startedAt: j.startedAt?.toISOString(),
  finishedAt: j.finishedAt?.toISOString(),
});

@Controller()
export class ImportController implements Pick<product.ProductServiceController, "startBulkImport" | "getBulkImportJob" | "listBulkImportJobs"> {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Queues the job and returns at once: the job row and its work-queue message (outbox) are one transaction; the worker
   * runs it in the background (poll GetBulkImportJob).
   */
  @GrpcMethod(product.PRODUCT_SERVICE_NAME)
  async startBulkImport(req: product.StartBulkImportRequest): Promise<product.BulkImportJob> {
    requireActor(req.actorId);
    const b = parse(startImportSchema, { categoryId: req.categoryId, fileKey: req.fileKey, dryRun: req.dryRun });
    if (!(await this.prisma.db.category.findUnique({ where: { id: b.categoryId }, select: { id: true } })))
      throw rpcError(status.INVALID_ARGUMENT, "Unknown category", { fields: { categoryId: "CATEGORY_UNKNOWN" } });
    const job = await this.prisma.db.$transaction(async (tx) => {
      const j = await tx.bulkImportJob.create({ data: { ...b, actorId: req.actorId } });
      await tx.catalogOutboxEvent.create({ data: outboxEvent("catalog.bulk_import.requested", j.id, { jobId: j.id }) });
      return j;
    });
    return toJob(job);
  }

  @GrpcMethod(product.PRODUCT_SERVICE_NAME)
  async getBulkImportJob(req: product.BulkImportJobRef): Promise<product.BulkImportJob> {
    const job = await this.prisma.db.bulkImportJob.findUnique({ where: { id: req.id } });
    if (!job) throw rpcError(status.NOT_FOUND, "Import not found");
    return toJob(job, asLocale(req.locale));
  }

  @GrpcMethod(product.PRODUCT_SERVICE_NAME)
  async listBulkImportJobs(req: product.ListBulkImportJobsRequest): Promise<product.BulkImportJobList> {
    const { limit } = parse(listImportsQuerySchema, { limit: req.limit || undefined });
    const jobs = await this.prisma.db.bulkImportJob.findMany({ orderBy: { createdAt: "desc" }, take: limit });
    return { items: jobs.map((j) => toJob(j, asLocale(req.locale))) };
  }
}
