import { status } from "@grpc/grpc-js";
import { type ArgumentsHost, Catch, Injectable, Logger, type OnModuleDestroy, type Type } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { BaseRpcExceptionFilter, type MicroserviceOptions, RpcException, Transport } from "@nestjs/microservices";
import { createPrismaClient } from "@repo/database";
import { type ProtoName, protoPath } from "@repo/proto";
import { HealthImplementation } from "grpc-health-check";

/** Shared by every microservice: one Prisma client per process (Neon POOLED url via node-postgres). */
@Injectable()
export class PrismaService implements OnModuleDestroy {
  readonly db = createPrismaClient();

  onModuleDestroy() {
    return this.db.$disconnect();
  }
}

type MaybeDbError = { code?: unknown; message?: unknown; meta?: { driverAdapterError?: { cause?: { kind?: unknown; originalCode?: unknown } } } };
/** Postgres: admin_shutdown, crash_shutdown, cannot_connect_now (a Neon compute suspending, restarting or waking). */
const PG_GONE = new Set(["57P01", "57P02", "57P03"]);

/**
 * The database connection dropped under the request: Prisma P1017 ("Server has closed the connection"), a driver
 * adapter ConnectionClosed (raw queries surface it as P2010), node-postgres "Connection terminated", ECONNRESET.
 */
export function isConnectionLost(e: unknown): boolean {
  if (typeof e !== "object" || e === null) return false;
  const { code, message, meta } = e as MaybeDbError;
  const cause = meta?.driverAdapterError?.cause;
  return (
    code === "P1017" ||
    code === "ECONNRESET" ||
    cause?.kind === "ConnectionClosed" ||
    PG_GONE.has(String(cause?.originalCode ?? code)) ||
    (typeof message === "string" && /Connection terminated|Server has closed the connection/i.test(message))
  );
}

/**
 * Global filter of every service (registered by startGrpcService). RpcExceptions pass through unchanged. A lost
 * database connection becomes UNAVAILABLE (the gateway answers 503, the client may retry): nothing is retried
 * here, a write may already have been applied. Anything else is logged and becomes INTERNAL (details stay here).
 */
@Catch()
export class ServiceExceptionFilter extends BaseRpcExceptionFilter {
  private readonly logger = new Logger("ServiceExceptionFilter");

  override catch(exception: unknown, host: ArgumentsHost) {
    if (exception instanceof RpcException) return super.catch(exception, host);
    const lost = isConnectionLost(exception);
    this.logger.error(lost ? `database connection lost: ${String((exception as Error).message)}` : exception);
    return super.catch(
      new RpcException(
        lost ? { code: status.UNAVAILABLE, message: "Database connection lost, try again" } : { code: status.INTERNAL, message: "Internal server error" },
      ),
      host,
    );
  }
}

/**
 * Starts a gRPC microservice for one proto package and adds the standard `grpc.health.v1.Health`
 * service (overall status "" = SERVING once the server is up). The gateway's /api/health/ready polls it.
 */
export async function startGrpcService(module: Type, pkg: ProtoName, defaultPort: number) {
  // Local dev reads the repo-root .env; in containers env comes from compose/orchestrator.
  try {
    process.loadEnvFile("../../.env");
  } catch {
    // no .env file: env is injected
  }
  const url = `0.0.0.0:${process.env.PORT ?? defaultPort}`;
  const app = await NestFactory.createMicroservice<MicroserviceOptions>(module, {
    transport: Transport.GRPC,
    options: {
      package: pkg,
      protoPath: protoPath(pkg),
      url,
      loader: { keepCase: false, longs: Number, defaults: true, oneofs: true },
      onLoadPackageDefinition: (_def, server) => new HealthImplementation({ "": "SERVING" }).addToServer(server),
    },
  });
  app.useGlobalFilters(new ServiceExceptionFilter());
  app.enableShutdownHooks();
  await app.listen();
  console.log(`${pkg} gRPC service listening on ${url}`);
  return app;
}
