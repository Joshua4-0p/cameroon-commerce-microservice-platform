import { type ArgumentsHost, Catch, HttpStatus, Logger } from "@nestjs/common";
import { BaseExceptionFilter } from "@nestjs/core";
import { status as GrpcStatus } from "@grpc/grpc-js";

/** gRPC status -> HTTP status (plan §2 "Errors"). Anything else is a 500. */
export const HTTP_BY_GRPC: Partial<Record<GrpcStatus, HttpStatus>> = {
  [GrpcStatus.INVALID_ARGUMENT]: HttpStatus.BAD_REQUEST,
  [GrpcStatus.UNAUTHENTICATED]: HttpStatus.UNAUTHORIZED,
  [GrpcStatus.PERMISSION_DENIED]: HttpStatus.FORBIDDEN,
  [GrpcStatus.NOT_FOUND]: HttpStatus.NOT_FOUND,
  [GrpcStatus.ALREADY_EXISTS]: HttpStatus.CONFLICT,
  [GrpcStatus.FAILED_PRECONDITION]: HttpStatus.CONFLICT,
  [GrpcStatus.UNAVAILABLE]: HttpStatus.SERVICE_UNAVAILABLE,
};

/** Shape of the error a ClientGrpc call rejects with (grpc-js ServiceError). */
const isGrpcError = (e: unknown): e is { code: GrpcStatus; details: string } =>
  typeof e === "object" && e !== null && typeof (e as { code?: unknown }).code === "number" && "details" in e;

/** Global filter: gRPC errors from the services become HTTP errors; Nest's HttpExceptions pass through unchanged. */
@Catch()
export class GrpcExceptionFilter extends BaseExceptionFilter {
  private readonly logger = new Logger("GrpcExceptionFilter");

  catch(exception: unknown, host: ArgumentsHost) {
    // Nest applies @Header() before the handler runs, so a public Cache-Control (locations, catalog) would also be sent
    // on a 404/503: an error response must never be cached.
    const res = host.switchToHttp().getResponse<{ headersSent?: boolean; setHeader(name: string, value: string): void }>();
    if (res.headersSent === false) res.setHeader("Cache-Control", "no-store");
    if (!isGrpcError(exception)) return super.catch(exception, host);

    const statusCode = HTTP_BY_GRPC[exception.code] ?? HttpStatus.INTERNAL_SERVER_ERROR;
    const internal = statusCode === HttpStatus.INTERNAL_SERVER_ERROR;
    if (internal) this.logger.error(`gRPC ${GrpcStatus[exception.code]}: ${exception.details}`);
    host
      .switchToHttp()
      .getResponse<{ status(code: number): { json(body: unknown): void } }>()
      .status(statusCode)
      .json({
        statusCode,
        // Internal details never leak to clients.
        message: internal ? "Internal server error" : exception.details,
        error: internal ? "INTERNAL" : GrpcStatus[exception.code],
      });
  }
}
