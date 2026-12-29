import { Metadata, status } from "@grpc/grpc-js";
import { type ArgumentsHost, type CallHandler, Catch, type ExecutionContext, Logger, type NestInterceptor, type Type } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { BaseRpcExceptionFilter, type ClientsProviderAsyncOptions, type MicroserviceOptions, RpcException, Transport } from "@nestjs/microservices";
import { CORRELATION_HEADER, grpcClientOptions, logger, NestLogger, withCorrelation } from "@repo/observability";
import { ERROR_DETAILS_KEY, type ProtoName, protoPath } from "@repo/proto";
import { firstValueFrom, type Observable } from "rxjs";
import { HealthImplementation } from "grpc-health-check";

export { PrismaService } from "./prisma";
import { PrismaService } from "./prisma";
import { Rabbit } from "./events";
export * from "./events";
export * from "./audit";

/** `details`: a JSON object sent as error-details metadata; the gateway merges it into the HTTP error body. */
export function rpcError(code: status, message: string, details?: object) {
  if (!details) return new RpcException({ code, message });
  const metadata = new Metadata();
  metadata.set(ERROR_DETAILS_KEY, JSON.stringify(details));
  return new RpcException({ code, message, metadata });
}

/** Calls another service; its gRPC error (code, message, error-details) reaches our own caller unchanged. */
export async function remote<T>(call: Observable<T>): Promise<T> {
  try {
    return await firstValueFrom(call);
  } catch (e) {
    const err = e as { code?: unknown; details?: unknown; metadata?: { get?(key: string): unknown[] } };
    if (typeof err.code !== "number") throw e;
    const raw = err.metadata?.get?.(ERROR_DETAILS_KEY)[0];
    throw rpcError(err.code, String(err.details ?? "Upstream service error"), raw ? (JSON.parse(String(raw)) as object) : undefined);
  }
}

type MaybeDbError = { code?: unknown; message?: unknown; meta?: { driverAdapterError?: { cause?: { kind?: unknown; originalCode?: unknown } } } };
/** Postgres: admin_shutdown, crash_shutdown, cannot_connect_now (a Neon compute suspending, restarting or waking). */
const PG_GONE = new Set(["57P01", "57P02", "57P03"]);

/**
 * The database connection dropped under the request: Prisma P1017 ("Server has closed the connection"), a driver
 * adapter ConnectionClosed (raw queries surface it as P2010), node-postgres "Connection terminated", ECONNRESET.
 * Or it could not be opened: P1001/P1002 or the adapter's DatabaseNotReachable ("Can't reach database server"), ETIMEDOUT.
 */
export function isConnectionLost(e: unknown): boolean {
  if (typeof e !== "object" || e === null) return false;
  const { code, message, meta } = e as MaybeDbError;
  const cause = meta?.driverAdapterError?.cause;
  return (
    code === "P1017" ||
    code === "P1001" ||
    code === "P1002" ||
    code === "ECONNRESET" ||
    code === "ETIMEDOUT" ||
    cause?.kind === "ConnectionClosed" ||
    cause?.kind === "DatabaseNotReachable" ||
    PG_GONE.has(String(cause?.originalCode ?? code)) ||
    (typeof message === "string" && /Connection terminated|Server has closed the connection/i.test(message))
  );
}

/** Postgres serialization failure or deadlock (40001, 40P01): Prisma P2034, or the adapter's kind on a raw query (P2010). */
export function isWriteConflict(e: unknown): boolean {
  if (typeof e !== "object" || e === null) return false;
  const { code, meta } = e as MaybeDbError;
  return code === "P2034" || meta?.driverAdapterError?.cause?.kind === "TransactionWriteConflict";
}

/** Prisma P2028: an interactive transaction could not start in time or expired (a slow database or a slow call inside it). */
const isTransactionTimeout = (e: unknown) => typeof e === "object" && e !== null && (e as MaybeDbError).code === "P2028";

/**
 * Global filter of every service (registered by startGrpcService). RpcExceptions pass through unchanged. A lost
 * database connection or a transaction timeout (P2028) becomes UNAVAILABLE (the gateway answers 503, the client may
 * retry): nothing is retried here, a write may already have been applied. A write conflict or deadlock (P2034) is
 * ABORTED (409). Anything else is logged and becomes INTERNAL (details stay here).
 */
@Catch()
export class ServiceExceptionFilter extends BaseRpcExceptionFilter {
  private readonly logger = new Logger("ServiceExceptionFilter");

  override catch(exception: unknown, host: ArgumentsHost) {
    if (exception instanceof RpcException) return super.catch(exception, host);
    const lost = isConnectionLost(exception);
    const busy = isTransactionTimeout(exception);
    const conflict = isWriteConflict(exception);
    this.logger.error(lost || busy || conflict ? `database: ${String((exception as Error).message)}` : exception);
    return super.catch(
      new RpcException(
        lost
          ? { code: status.UNAVAILABLE, message: "Database connection lost, try again" }
          : busy
            ? { code: status.UNAVAILABLE, message: "Database busy, try again" }
            : conflict
              ? { code: status.ABORTED, message: "Changed at the same time elsewhere, try again" }
              : { code: status.INTERNAL, message: "Internal server error" },
      ),
      host,
    );
  }
}

/** Every gRPC method runs under the caller's correlation id (metadata x-correlation-id), or a new one. */
class CorrelationInterceptor implements NestInterceptor {
  intercept(ctx: ExecutionContext, next: CallHandler) {
    const metadata = ctx.switchToRpc().getContext<Metadata | undefined>();
    return withCorrelation(metadata?.get?.(CORRELATION_HEADER)[0], () => next.handle());
  }
}

/**
 * Client of another service for `ClientsModule.registerAsync([...])` (injection token = proto package name): URL from
 * `envVar` (read after .env loads), correlation id and default deadline on every call, keepalive pings.
 */
export const grpcClient = (name: ProtoName, envVar: string, port: number): ClientsProviderAsyncOptions => ({
  name,
  useFactory: () => ({
    transport: Transport.GRPC,
    options: {
      package: name,
      protoPath: protoPath(name),
      url: process.env[envVar] ?? `localhost:${port}`,
      loader: { keepCase: false, longs: Number, defaults: true, oneofs: false },
      ...grpcClientOptions(),
    },
  }),
});

/**
 * Startup configuration check (A-M6, C-I5): a missing variable stops the process with one clear error instead of
 * failing on first use or falling back to localhost. `prodOnly`: required when NODE_ENV=production only (local dev
 * defaults to the docker-compose Redis and RabbitMQ).
 */
export function requireEnv(names: string[], prodOnly: string[] = [], env: NodeJS.ProcessEnv = process.env) {
  const missing = [...names, ...(env.NODE_ENV === "production" ? prodOnly : [])].filter((n) => !env[n]);
  if (missing.length) {
    logger.fatal(`missing configuration: ${missing.join(", ")}`);
    throw new Error(`Missing configuration: ${missing.join(", ")}`);
  }
}

/** How often the gRPC health status re-checks the database and the broker. */
export const HEALTH_PROBE_MS = 15_000;
/** Health status from cheap probes: `SELECT 1` and the RabbitMQ connection's state. A dependency the service lacks counts as up. */
export async function probeHealth(deps: { prisma?: Pick<PrismaService, "db">; rabbit?: Pick<Rabbit, "conn"> }): Promise<"SERVING" | "NOT_SERVING"> {
  const db = deps.prisma ? await deps.prisma.db.$queryRaw`SELECT 1`.then(() => true, () => false) : true;
  const broker = deps.rabbit ? deps.rabbit.conn.ready : true;
  return db && broker ? "SERVING" : "NOT_SERVING";
}

/**
 * Starts a gRPC microservice for one proto package and adds the standard `grpc.health.v1.Health` service. The overall
 * status ("") is SERVING once the server is up, then follows probeHealth (database + broker) every HEALTH_PROBE_MS. The
 * gateway's /api/health/ready polls it. (Redis is not probed.)
 * Binds GRPC_BIND_HOST (default 127.0.0.1: reachable from this machine only; on a private container network set
 * 0.0.0.0 and never publish the port). Logs are pino JSON lines (@repo/observability).
 */
export async function startGrpcService(module: Type, pkg: ProtoName, defaultPort: number) {
  // Local dev reads the repo-root .env; in containers env comes from compose/orchestrator.
  try {
    process.loadEnvFile("../../.env");
  } catch {
    // no .env file: env is injected
  }
  const url = `${process.env.GRPC_BIND_HOST ?? "127.0.0.1"}:${process.env.PORT ?? defaultPort}`;
  const health = new HealthImplementation({ "": "SERVING" });
  const app = await NestFactory.createMicroservice<MicroserviceOptions>(module, {
    logger: new NestLogger(),
    transport: Transport.GRPC,
    options: {
      package: pkg,
      protoPath: protoPath(pkg),
      url,
      loader: { keepCase: false, longs: Number, defaults: true, oneofs: false },
      // Pings idle clients (the gateway's long-lived streams): a dead peer's streams are closed within ~80 s.
      keepalive: { keepaliveTimeMs: 60_000, keepaliveTimeoutMs: 20_000 },
      onLoadPackageDefinition: (_def, server) => health.addToServer(server),
    },
  });
  app.useGlobalFilters(new ServiceExceptionFilter());
  app.useGlobalInterceptors(new CorrelationInterceptor());
  app.enableShutdownHooks();
  await app.listen();
  logger.info(`${pkg} gRPC service listening on ${url}`);
  const optional = <T>(t: Type<T>) => {
    try {
      return app.get(t, { strict: false });
    } catch {
      return undefined; // this service has none
    }
  };
  const deps = { prisma: optional(PrismaService), rabbit: optional(Rabbit) };
  let probing = false;
  setInterval(() => {
    if (probing) return;
    probing = true;
    void probeHealth(deps)
      .then((s) => health.setStatus("", s))
      .finally(() => (probing = false));
  }, HEALTH_PROBE_MS).unref();
  return app;
}
