import { type CallHandler, type ExecutionContext, Injectable, type NestInterceptor } from "@nestjs/common";
import { acceptCorrelationId, CORRELATION_HEADER, logger, withCorrelation } from "@repo/observability";

type Req = { method: string; originalUrl: string; ip?: string; headers: Record<string, unknown>; correlationId?: string };
type Res = { statusCode: number; setHeader(name: string, value: string): void; on(event: "finish", cb: () => void): void };

/**
 * Express middleware, first in the chain: gives the request its correlation id (the client's X-Correlation-Id when it
 * looks sane, else a new one), echoes it in the response header, and writes one access-log line when the response is
 * sent: method, path (never the query string: the Campay webhook carries its signature there), status, duration. 5xx
 * lines are level "error": the error-rate alert counts them (docs/04-production-runbook.md).
 */
export function accessLog(req: Req, res: Res, next: () => void) {
  const id = acceptCorrelationId(req.headers[CORRELATION_HEADER]);
  req.correlationId = id;
  res.setHeader("X-Correlation-Id", id);
  const start = process.hrtime.bigint();
  res.on("finish", () => {
    const path = req.originalUrl.split("?")[0];
    const fields = { correlationId: id, method: req.method, path, status: res.statusCode, ms: Math.round(Number(process.hrtime.bigint() - start) / 1e6), ip: req.ip };
    if (res.statusCode >= 500) logger.error(fields, "request failed");
    else if (path.startsWith("/api/health")) logger.debug(fields, "request");
    else logger.info(fields, "request");
  });
  withCorrelation(id, next);
}

/**
 * Global interceptor: the handler, and so every gRPC call it makes (metadata x-correlation-id) and every log line, runs
 * under the request's correlation id. Each Socket.IO message gets a new one.
 */
@Injectable()
export class CorrelationInterceptor implements NestInterceptor {
  intercept(ctx: ExecutionContext, next: CallHandler) {
    const id = ctx.getType() === "http" ? ctx.switchToHttp().getRequest<Req>().correlationId : undefined;
    return withCorrelation(id, () => next.handle());
  }
}
