import { Injectable, type OnModuleDestroy } from "@nestjs/common";
import { createPrismaClient } from "@repo/database";
import { correlationId } from "@repo/observability";

/** Shared by every microservice: one Prisma client per process (Neon POOLED url via node-postgres). Outbox rows get the correlation id. */
@Injectable()
export class PrismaService implements OnModuleDestroy {
  readonly db = createPrismaClient(undefined, correlationId);

  onModuleDestroy() {
    return this.db.$disconnect();
  }
}
