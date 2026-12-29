import { Injectable, type OnModuleDestroy } from "@nestjs/common";
import { createPrismaClient } from "@repo/database";
import { correlationId } from "@repo/observability";
import { healthDeps } from "./health-deps";

/** Shared by every microservice: one Prisma client per process (Neon POOLED url via node-postgres). Outbox rows get the correlation id. */
@Injectable()
export class PrismaService implements OnModuleDestroy {
  readonly db = createPrismaClient(undefined, correlationId);

  constructor() {
    healthDeps.prisma = this;
  }

  onModuleDestroy() {
    return this.db.$disconnect();
  }
}
