import { Injectable, type OnModuleDestroy, type Type } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { type MicroserviceOptions, Transport } from "@nestjs/microservices";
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
  app.enableShutdownHooks();
  await app.listen();
  console.log(`${pkg} gRPC service listening on ${url}`);
  return app;
}
