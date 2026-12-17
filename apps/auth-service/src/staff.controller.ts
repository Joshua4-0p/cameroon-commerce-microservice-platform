import { Controller } from "@nestjs/common";
import { GrpcMethod } from "@nestjs/microservices";
import { status } from "@grpc/grpc-js";
import { Prisma, type User as DbUser } from "@repo/database";
import { inviteStaffSchema, STAFF_ROLES, staffEmailSchema, z } from "@repo/contracts";
import { auth } from "@repo/proto";
import { listAuditLog, PrismaService } from "@repo/service-kit";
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
export class StaffController
  implements Pick<auth.AuthServiceController, "listStaff" | "inviteStaff" | "setRole" | "setActive" | "setEmail" | "listCustomers" | "getCustomer" | "listUsersByIds" | "listAuditLog">
{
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

  /**
   * A staff member's email (where admin emails go, Phase 7): their own (actor = user), or anyone's by an active ADMIN.
   * Customers' emails are not changed here. Unique (ALREADY_EXISTS); "" removes it. Audited in the same transaction.
   */
  @GrpcMethod(auth.AUTH_SERVICE_NAME)
  async setEmail(req: auth.SetEmailRequest): Promise<auth.User> {
    if (!req.actorId || !req.userId) throw rpcError(status.INVALID_ARGUMENT, "actorId and userId are required");
    const email = parse(staffEmailSchema, req.email) || null;
    try {
      const user = await this.prisma.db.$transaction(async (tx) => {
        if (req.actorId !== req.userId) await assertActiveAdmin(tx, req.actorId);
        const before = await tx.user.findUnique({ where: { id: req.userId } });
        if (!before) throw rpcError(status.NOT_FOUND, "User not found");
        if (before.role === "CUSTOMER") throw rpcError(status.PERMISSION_DENIED, "Only staff emails are set here");
        // Own email: the JWT outlives a deactivation by up to one access TTL (as for assertActiveAdmin).
        if (req.actorId === req.userId && !before.isActive) throw rpcError(status.PERMISSION_DENIED, "This account is deactivated");
        if (before.email === email) return before;
        const after = await tx.user.update({ where: { id: req.userId }, data: { email } });
        await writeAudit(tx, { actorId: req.actorId, action: "staff.set_email", entity: "User", entityId: req.userId, before: { email: before.email }, after: { email } });
        return after;
      });
      return toUser(user);
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw rpcError(status.ALREADY_EXISTS, "Another account already uses this email");
      throw e;
    }
  }

  /**
   * Customers (F33): role CUSTOMER only, newest sign-ups first. search: part of the name or email, or 3+ phone digits.
   * only_ids (with restrict_to_ids) / exclude_ids: the gateway's Buyers / Never ordered views (one array parameter each).
   */
  @GrpcMethod(auth.AUTH_SERVICE_NAME)
  async listCustomers(req: auth.ListCustomersRequest): Promise<auth.CustomerPage> {
    const page = Math.min(Math.max(req.page || 1, 1), 10_000);
    const pageSize = Math.min(Math.max(req.pageSize || 50, 1), 100);
    const conds = [Prisma.sql`role = 'CUSTOMER'`];
    const q = req.search?.trim().slice(0, 100);
    if (q) {
      const like = `%${q.replace(/[\\%_]/g, "\\$&")}%`;
      const digits = q.replace(/\D/g, "");
      const phone = digits.length >= 3 ? Prisma.sql` OR phone LIKE ${`%${digits.slice(-9)}%`}` : Prisma.empty;
      conds.push(Prisma.sql`("fullName" ILIKE ${like} OR email ILIKE ${like}${phone})`);
    }
    if (req.restrictToIds) conds.push(Prisma.sql`id = ANY(${req.onlyIds}::text[])`);
    if (req.excludeIds.length) conds.push(Prisma.sql`NOT (id = ANY(${req.excludeIds}::text[]))`);
    const where = Prisma.join(conds, " AND ");
    const db = this.prisma.db;
    const [rows, [{ total }]] = await Promise.all([
      db.$queryRaw<DbUser[]>`SELECT * FROM auth."User" WHERE ${where} ORDER BY "createdAt" DESC, id DESC LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
      db.$queryRaw<{ total: number }[]>`SELECT count(*)::int AS total FROM auth."User" WHERE ${where}`,
    ]);
    return { items: rows.map(toSummary), total, page, pageSize };
  }

  @GrpcMethod(auth.AUTH_SERVICE_NAME)
  async getCustomer(req: auth.GetUserRequest): Promise<auth.UserSummary> {
    const u = req.id ? await this.prisma.db.user.findFirst({ where: { id: req.id, role: "CUSTOMER" } }) : null;
    if (!u) throw rpcError(status.NOT_FOUND, "Customer not found");
    return toSummary(u);
  }

  /** Names for admin lists (buyers, order customers, audit actors): any role; unknown ids are omitted. */
  @GrpcMethod(auth.AUTH_SERVICE_NAME)
  async listUsersByIds(req: auth.UserIds): Promise<auth.UserSummaryList> {
    if (req.ids.length > 500) throw rpcError(status.INVALID_ARGUMENT, "At most 500 ids");
    const rows = req.ids.length ? await this.prisma.db.user.findMany({ where: { id: { in: req.ids } } }) : [];
    return { items: rows.map(toSummary) };
  }

  @GrpcMethod(auth.AUTH_SERVICE_NAME)
  listAuditLog(req: auth.AuditLogRequest): Promise<auth.AuditLogPage> {
    return listAuditLog(this.prisma.db.auditLog, req);
  }
}

const toSummary = (u: DbUser): auth.UserSummary => ({
  id: u.id,
  phone: u.phone,
  email: u.email ?? undefined,
  fullName: u.fullName,
  role: u.role,
  locale: u.locale,
  isActive: u.isActive,
  createdAt: u.createdAt.toISOString(),
});
