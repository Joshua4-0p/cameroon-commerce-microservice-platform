import { type ArgumentsHost, Catch, HttpStatus, Logger } from "@nestjs/common";
import { BaseExceptionFilter } from "@nestjs/core";
import { status as GrpcStatus } from "@grpc/grpc-js";
import { ERROR_DETAILS_KEY } from "@repo/proto";

/** gRPC status -> HTTP status (plan §2 "Errors"). Anything else is a 500. */
export const HTTP_BY_GRPC: Partial<Record<GrpcStatus, HttpStatus>> = {
  [GrpcStatus.INVALID_ARGUMENT]: HttpStatus.BAD_REQUEST,
  [GrpcStatus.UNAUTHENTICATED]: HttpStatus.UNAUTHORIZED,
  [GrpcStatus.PERMISSION_DENIED]: HttpStatus.FORBIDDEN,
  [GrpcStatus.NOT_FOUND]: HttpStatus.NOT_FOUND,
  [GrpcStatus.ALREADY_EXISTS]: HttpStatus.CONFLICT,
  [GrpcStatus.FAILED_PRECONDITION]: HttpStatus.CONFLICT,
  [GrpcStatus.ABORTED]: HttpStatus.CONFLICT, // a write conflict or deadlock: try again
  [GrpcStatus.UNAVAILABLE]: HttpStatus.SERVICE_UNAVAILABLE,
  [GrpcStatus.DEADLINE_EXCEEDED]: HttpStatus.GATEWAY_TIMEOUT, // the call's deadline (GRPC_DEADLINE_MS) passed: try again
  [GrpcStatus.RESOURCE_EXHAUSTED]: HttpStatus.TOO_MANY_REQUESTS,
};

/** Shape of the error a ClientGrpc call rejects with (grpc-js ServiceError). */
const isGrpcError = (e: unknown): e is { code: GrpcStatus; details: string; metadata?: { get?(key: string): unknown[] } } =>
  typeof e === "object" && e !== null && typeof (e as { code?: unknown }).code === "number" && "details" in e;

/**
 * An AWS SDK failure (presigned upload/download URLs are signed in the gateway): expired or missing credentials
 * (CredentialsProviderError, ExpiredToken...) or any S3 service error (they carry `$metadata`).
 */
const AWS_CREDENTIAL_ERRORS = new Set(["CredentialsProviderError", "ExpiredToken", "ExpiredTokenException", "TokenRefreshRequired", "InvalidAccessKeyId", "SignatureDoesNotMatch"]);
export const isStorageError = (e: unknown) =>
  typeof e === "object" && e !== null && (AWS_CREDENTIAL_ERRORS.has(String((e as { name?: unknown }).name)) || "$metadata" in e);

/** Structured details a service attached (e.g. INSUFFICIENT_STOCK and its lines), merged into the JSON body. */
function detailsOf(e: { metadata?: { get?(key: string): unknown[] } }): object {
  const raw = e.metadata?.get?.(ERROR_DETAILS_KEY)?.[0];
  if (raw === undefined) return {};
  try {
    const d: unknown = JSON.parse(String(raw));
    return typeof d === "object" && d !== null ? d : {};
  } catch {
    return {};
  }
}

/** Global filter: gRPC errors from the services become HTTP errors; Nest's HttpExceptions pass through unchanged. */
@Catch()
export class GrpcExceptionFilter extends BaseExceptionFilter {
  private readonly logger = new Logger("GrpcExceptionFilter");

  catch(exception: unknown, host: ArgumentsHost) {
    // Nest applies @Header() before the handler runs, so a public Cache-Control (locations, catalog) would also be sent
    // on a 404/503: an error response must never be cached.
    const res = host.switchToHttp().getResponse<{ headersSent?: boolean; setHeader(name: string, value: string): void }>();
    if (res.headersSent === false) res.setHeader("Cache-Control", "no-store");
    if (isStorageError(exception)) {
      // The UI says "image storage unavailable" instead of a network error; details stay in the log.
      this.logger.error(`storage: ${(exception as Error).name}: ${(exception as Error).message}`);
      return host
        .switchToHttp()
        .getResponse<{ status(code: number): { json(body: unknown): void } }>()
        .status(HttpStatus.SERVICE_UNAVAILABLE)
        .json({ statusCode: 503, message: "File storage unavailable, try again later", error: "STORAGE_UNAVAILABLE" });
    }
    if (!isGrpcError(exception)) return super.catch(exception, host);

    const statusCode = HTTP_BY_GRPC[exception.code] ?? HttpStatus.INTERNAL_SERVER_ERROR;
    const internal = statusCode === HttpStatus.INTERNAL_SERVER_ERROR;
    if (internal || statusCode === HttpStatus.GATEWAY_TIMEOUT) this.logger.error(`gRPC ${GrpcStatus[exception.code]}: ${exception.details}`);
    host
      .switchToHttp()
      .getResponse<{ status(code: number): { json(body: unknown): void } }>()
      .status(statusCode)
      .json({
        statusCode,
        // Internal details never leak to clients (grpc-js's UNAVAILABLE text names hosts and ports).
        message: internal
          ? "Internal server error"
          : exception.code === GrpcStatus.UNAVAILABLE || exception.code === GrpcStatus.DEADLINE_EXCEEDED
            ? "Service unavailable, try again"
            : exception.details,
        error: internal ? "INTERNAL" : GrpcStatus[exception.code],
        ...(internal ? {} : detailsOf(exception)),
      });
  }
}
