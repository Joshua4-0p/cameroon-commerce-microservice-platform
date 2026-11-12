import { Controller } from "@nestjs/common";
import { GrpcMethod } from "@nestjs/microservices";
import { status } from "@grpc/grpc-js";
import { Prisma, type User as DbUser } from "@repo/database";
import { inviteStaffSchema, STAFF_ROLES, z } from "@repo/contracts";
import { auth } from "@repo/proto";
import { PrismaService } from "@repo/service-kit";
import { parse, revokeAllSessions, rpcError, toUser } from "./auth.controller";
import { hashPassword, temporaryPassword } from "./crypto";

type Tx = Prisma.TransactionClient;

/**
 * Audit log writer (F24): call it with the SAME transaction client that makes the change, so the
 * change and its audit row commit or roll back together. Other services copy this function with their model.
 */
export const writeAudit = (
  tx: Tx,
  entry: { actorId: string; action: string; entity: string; entityId: string; before?: object | null; after?: object | null },
) =>
  tx.auditLog.create({
    data: {
      ...entry,
      before: entry.before ?? Prisma.DbNull,
      after: entry.after ?? Prisma.DbNull,
    },
  });

const staffRole = z.enum(STAFF_ROLES);

/**
 * The gateway checks the ADMIN role from the access JWT, which stays valid up to one access TTL after a
 * demotion or deactivation. Staff mutations re-check the actor in the DB so a just-removed admin cannot,
 * in that window, invite a fresh ADMIN (and receive its password) or demote the admin who removed them.
 */
const assertActiveAdmin = async (tx: Tx, actorId: string) => {
  const actor = await tx.user.findUnique({ where: { id: actorId }, select: { role: true, isActive: true } });
  if (actor?.role !== "ADMIN" || !actor.isActive) throw rpcError(status.PERMISSION_DENIED, "Only an active admin can manage staff");
};

// Callers (the gateway) have already checked the JWT role; mutations re-check it in the DB (assertActiveAdmin).
@Controller()
export class StaffController implements Pick<auth.AuthServiceController, "listStaff" | "inviteStaff" | "setRole" | "setActive"> {
  constructor(private readonly prisma: PrismaService) {}

  @GrpcMethod(auth.AUTH_SERVICE_NAME)
  async listStaff(): Promise<auth.StaffList> {
    const rows = await this.prisma.db.user.findMany({ where: { role: { not: "CUSTOMER" } }, orderBy: { createdAt: "asc" } });
    return { items: rows.map(toUser) };
  }

  @GrpcMethod(auth.AUTH_SERVICE_NAME)
  async inviteStaff(req: auth.InviteStaffRequest): Promise<auth.InviteStaffResponse> {
    const input = parse(inviteStaffSchema, req);
    if (!req.actorId) throw rpcError(status.INVALID_ARGUMENT, "actorId is required");
    // ponytail: no email/SMS until Phase 7, so the one-time password is shown once to the admin.
    const password = temporaryPassword();
    const passwordHash = await hashPassword(password);
    try {
      const user = await this.prisma.db.$transaction(async (tx) => {
        await assertActiveAdmin(tx, req.actorId);
        const created = await tx.user.create({
          data: { ...input, passwordHash, mustChangePassword: true },
        });
        await writeAudit(tx, { actorId: req.actorId, action: "staff.invite", entity: "User", entityId: created.id, after: toUser(created) });
        return created;
      });
      return { user: toUser(user), temporaryPassword: password };
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002")
        throw rpcError(status.ALREADY_EXISTS, "An account with this phone or email already exists");
      throw e;
    }
  }

  @GrpcMethod(auth.AUTH_SERVICE_NAME)
  async setRole(req: auth.SetRoleRequest): Promise<auth.User> {
    const role = parse(staffRole, req.role);
    return this.mutate(req.actorId, req.userId, "staff.set_role", { role });
  }

  @GrpcMethod(auth.AUTH_SERVICE_NAME)
  async setActive(req: auth.SetActiveRequest): Promise<auth.User> {
    return this.mutate(req.actorId, req.userId, "staff.set_active", { isActive: req.active });
  }

  /** Update + audit in one transaction. Signs the user out everywhere so the change applies within one access TTL. */
  private async mutate(actorId: string, userId: string, action: string, data: Partial<Pick<DbUser, "role" | "isActive">>) {
    if (!actorId || !userId) throw rpcError(status.INVALID_ARGUMENT, "actorId and userId are required");
    // Admins cannot demote or deactivate themselves, so there is always at least one active admin.
    if (actorId === userId) throw rpcError(status.FAILED_PRECONDITION, "You cannot change your own role or status");
    const user = await this.prisma.db.$transaction(async (tx) => {
      await assertActiveAdmin(tx, actorId);
      const before = await tx.user.findUnique({ where: { id: userId } });
      if (!before) throw rpcError(status.NOT_FOUND, "User not found");
      const after = await tx.user.update({ where: { id: userId }, data });
      await writeAudit(tx, { actorId, action, entity: "User", entityId: userId, before: toUser(before), after: toUser(after) });
      await revokeAllSessions(tx, userId);
      return after;
    });
    return toUser(user);
  }
}
