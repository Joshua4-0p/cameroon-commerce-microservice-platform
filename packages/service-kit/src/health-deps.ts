import type { Rabbit } from "./events";
import type { PrismaService } from "./prisma";

/**
 * What startGrpcService's readiness probe checks: the Prisma client and RabbitMQ connection, set by their constructors
 * when this service has them. (Looking them up with app.get() logs an error and aborts Nest in a service without them.)
 */
export const healthDeps: { prisma?: Pick<PrismaService, "db">; rabbit?: Pick<Rabbit, "conn"> } = {};
