import { Injectable, type OnModuleDestroy } from "@nestjs/common";
import { createPrismaClient } from "@repo/database";

/** Shared by every microservice: one Prisma client per process (Neon POOLED url via node-postgres). */
@Injectable()
export class PrismaService implements OnModuleDestroy {
  readonly db = createPrismaClient();

  onModuleDestroy() {
    return this.db.$disconnect();
  }
}
