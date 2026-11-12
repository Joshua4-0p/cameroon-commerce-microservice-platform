import { Injectable, type OnModuleDestroy } from "@nestjs/common";
import { createPrismaClient } from "@repo/database";

// ponytail: per-service copy; move into @repo/database when a second service needs it.
@Injectable()
export class PrismaService implements OnModuleDestroy {
  readonly db = createPrismaClient(); // Neon POOLED url via node-postgres (long-running container)

  onModuleDestroy() {
    return this.db.$disconnect();
  }
}
