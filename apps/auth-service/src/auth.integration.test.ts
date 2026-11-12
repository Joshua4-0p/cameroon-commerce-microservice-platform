// Integration tests against the dev DB (CI: a Neon branch per run). Every row uses a random phone and is deleted afterwards.
import { status } from "@grpc/grpc-js";
import { RpcException } from "@nestjs/microservices";
import { PrismaService } from "@repo/service-kit";
import { decodeJwt } from "jose";
import { afterAll, describe, expect, it, vi } from "vitest";
import { AuthController } from "./auth.controller";
import { StaffController } from "./staff.controller";

process.env.JWT_ACCESS_SECRET ??= "test-only-secret-at-least-32-characters-long";

const prisma = new PrismaService();
const authCtl = new AuthController(prisma);
const staffCtl = new StaffController(prisma);
const userIds: string[] = [];

const randomPhone = () => `+2376${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`;
const register = async (extra: Partial<{ password: string; email: string }> = {}) => {
  const tokens = await authCtl.register({ phone: randomPhone(), password: "secret123", fullName: "Test User", locale: "en", ...extra });
  userIds.push(tokens.user!.id);
  return tokens;
};
/** Resolves to the gRPC status code an RPC failed with. */
const codeOf = (p: Promise<unknown>) =>
  p.then(
    () => "resolved",
    (e: unknown) => (e instanceof RpcException ? (e.getError() as { code: status }).code : e),
  );

afterAll(async () => {
  await prisma.db.auditLog.deleteMany({ where: { entityId: { in: userIds } } });
  await prisma.db.user.deleteMany({ where: { id: { in: userIds } } }); // refresh tokens cascade
  await prisma.onModuleDestroy();
});

describe.skipIf(!process.env.DATABASE_URL)("auth-service against the database", () => {
  describe("register / login", () => {
    it("registers a customer, stores an argon2id hash and issues tokens", async () => {
      const email = `reg-${Date.now()}@example.cm`;
      const t = await register({ email: email.toUpperCase() });
      expect(t.user).toMatchObject({ role: "CUSTOMER", locale: "en", email, mustChangePassword: false });
      expect(decodeJwt(t.accessToken)).toMatchObject({ sub: t.user!.id, role: "CUSTOMER" });
      expect(t.accessMaxAge).toBe(900);
      expect(t.refreshMaxAge).toBe(2_592_000);
      const row = await prisma.db.user.findUniqueOrThrow({ where: { id: t.user!.id } });
      expect(row.passwordHash).toMatch(/^\$argon2id\$/);
      // email collision
      await expect(codeOf(register({ email }))).resolves.toBe(status.ALREADY_EXISTS);
    });

    it("rejects invalid register payloads with INVALID_ARGUMENT", async () => {
      const bad = [
        { phone: "12345", password: "secret123", fullName: "X", locale: "fr" },
        { phone: "671234567", password: "short", fullName: "X", locale: "fr" },
        { phone: "671234567", password: "secret123", fullName: "", locale: "fr" },
        { phone: "671234567", password: "secret123", fullName: "X", locale: "de" },
      ];
      for (const req of bad) await expect(codeOf(authCtl.register(req))).resolves.toBe(status.INVALID_ARGUMENT);
    });

    it("logs in by phone (any accepted format) or email; wrong password is UNAUTHENTICATED", async () => {
      const t = await register({ email: `login-${Date.now()}@example.cm` });
      const local = t.user!.phone.slice(4);
      expect((await authCtl.login({ identifier: `${local.slice(0, 3)} ${local.slice(3)}`, password: "secret123" })).user!.id).toBe(t.user!.id);
      expect((await authCtl.login({ identifier: t.user!.email!.toUpperCase(), password: "secret123" })).user!.id).toBe(t.user!.id);
      await expect(codeOf(authCtl.login({ identifier: t.user!.phone, password: "nope-nope" }))).resolves.toBe(status.UNAUTHENTICATED);
      await expect(codeOf(authCtl.login({ identifier: randomPhone(), password: "secret123" }))).resolves.toBe(status.UNAUTHENTICATED);
      await expect(codeOf(authCtl.login({ identifier: "", password: "x" }))).resolves.toBe(status.INVALID_ARGUMENT);
    });
  });

  describe("refresh rotation", () => {
    it("rotates; reusing a rotated token revokes the whole family", async () => {
      const t0 = await register();
      const t1 = await authCtl.refresh({ refreshToken: t0.refreshToken });
      expect(t1.refreshToken).not.toBe(t0.refreshToken);
      const t2 = await authCtl.refresh({ refreshToken: t1.refreshToken }); // legit chain continues

      // An attacker replays t0 (already rotated): reuse detected...
      await expect(codeOf(authCtl.refresh({ refreshToken: t0.refreshToken }))).resolves.toBe(status.UNAUTHENTICATED);
      // ...and the current, never-used token of the same family is dead too.
      await expect(codeOf(authCtl.refresh({ refreshToken: t2.refreshToken }))).resolves.toBe(status.UNAUTHENTICATED);
      const live = await prisma.db.refreshToken.count({ where: { userId: t0.user!.id, revokedAt: null } });
      expect(live).toBe(0);
    });

    it("reuse revokes only that family, not the user's other sessions", async () => {
      const a = await register();
      const b = await authCtl.login({ identifier: a.user!.phone, password: "secret123" }); // second device
      await authCtl.refresh({ refreshToken: a.refreshToken });
      await codeOf(authCtl.refresh({ refreshToken: a.refreshToken }));
      await expect(authCtl.refresh({ refreshToken: b.refreshToken })).resolves.toMatchObject({ user: { id: a.user!.id } });
    });

    it("rejects unknown and expired tokens; logout revokes the family", async () => {
      await expect(codeOf(authCtl.refresh({ refreshToken: "not-a-token" }))).resolves.toBe(status.UNAUTHENTICATED);
      const t = await register();
      await authCtl.logout({ refreshToken: t.refreshToken });
      await expect(codeOf(authCtl.refresh({ refreshToken: t.refreshToken }))).resolves.toBe(status.UNAUTHENTICATED);

      const u = await register();
      await prisma.db.refreshToken.updateMany({ where: { userId: u.user!.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
      await expect(codeOf(authCtl.refresh({ refreshToken: u.refreshToken }))).resolves.toBe(status.UNAUTHENTICATED);
    });
  });

  describe("me / password", () => {
    it("updates locale and changes password (signing out other sessions)", async () => {
      const t = await register();
      expect((await authCtl.updateMe({ userId: t.user!.id, locale: "fr" })).locale).toBe("fr");
      await expect(codeOf(authCtl.updateMe({ userId: t.user!.id, locale: "xx" }))).resolves.toBe(status.INVALID_ARGUMENT);

      await expect(codeOf(authCtl.changePassword({ userId: t.user!.id, currentPassword: "bad-pass", newPassword: "newsecret1" }))).resolves.toBe(
        status.INVALID_ARGUMENT,
      );
      const next = await authCtl.changePassword({ userId: t.user!.id, currentPassword: "secret123", newPassword: "newsecret1" });
      await expect(codeOf(authCtl.refresh({ refreshToken: t.refreshToken }))).resolves.toBe(status.UNAUTHENTICATED);
      await expect(authCtl.refresh({ refreshToken: next.refreshToken })).resolves.toBeTruthy();
      await expect(authCtl.login({ identifier: t.user!.phone, password: "newsecret1" })).resolves.toBeTruthy();
    });
  });

  describe("staff management + audit log", () => {
    const makeAdmin = async () => {
      const t = await register();
      await prisma.db.user.update({ where: { id: t.user!.id }, data: { role: "ADMIN" } });
      return t.user!.id;
    };

    it("invites staff with a one-time password that must be changed", async () => {
      const adminId = await makeAdmin();
      const res = await staffCtl.inviteStaff({ actorId: adminId, phone: randomPhone(), fullName: "Clerk", role: "SUPPORT_AGENT", locale: "fr" });
      userIds.push(res.user!.id);
      expect(res.user).toMatchObject({ role: "SUPPORT_AGENT", mustChangePassword: true });
      const login = await authCtl.login({ identifier: res.user!.phone, password: res.temporaryPassword });
      expect(decodeJwt(login.accessToken)).toMatchObject({ role: "SUPPORT_AGENT", mcp: true });
      const changed = await authCtl.changePassword({ userId: res.user!.id, currentPassword: res.temporaryPassword, newPassword: "mynewpass1" });
      expect(changed.user!.mustChangePassword).toBe(false);
      expect(decodeJwt(changed.accessToken).mcp).toBeUndefined();

      const audit = await prisma.db.auditLog.findMany({ where: { entityId: res.user!.id } });
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({ actorId: adminId, action: "staff.invite", entity: "User", before: null });
      expect(JSON.stringify(audit[0].after)).not.toContain("argon2");
      expect((await staffCtl.listStaff()).items.map((u) => u.id)).toContain(res.user!.id);
    });

    it("writes the audit row with the role change, and rolls the change back if the audit write fails", async () => {
      const adminId = await makeAdmin();
      const target = await register();
      const id = target.user!.id;

      const updated = await staffCtl.setRole({ actorId: adminId, userId: id, role: "INVENTORY_MANAGER" });
      expect(updated.role).toBe("INVENTORY_MANAGER");
      const [row] = await prisma.db.auditLog.findMany({ where: { entityId: id, action: "staff.set_role" } });
      expect(row).toMatchObject({ actorId: adminId, before: { role: "CUSTOMER" }, after: { role: "INVENTORY_MANAGER" } });
      // role change signs the user out everywhere
      await expect(codeOf(authCtl.refresh({ refreshToken: target.refreshToken }))).resolves.toBe(status.UNAUTHENTICATED);

      // Same transaction: make the audit insert fail inside the transaction -> the role update must roll back.
      const db = prisma.db;
      const realTx = db.$transaction.bind(db) as (fn: (tx: unknown) => Promise<unknown>) => Promise<unknown>;
      const spy = vi.spyOn(db, "$transaction").mockImplementation(((fn: (tx: unknown) => Promise<unknown>) =>
        realTx((tx) =>
          fn(
            new Proxy(tx as object, {
              get: (t, k) =>
                k === "auditLog" ? { create: () => Promise.reject(new Error("audit insert failed")) } : Reflect.get(t, k),
            }),
          ),
        )) as never);
      await expect(staffCtl.setRole({ actorId: adminId, userId: id, role: "SUPPORT_AGENT" })).rejects.toThrow("audit insert failed");
      spy.mockRestore();
      expect((await db.user.findUniqueOrThrow({ where: { id } })).role).toBe("INVENTORY_MANAGER");
      expect(await db.auditLog.count({ where: { entityId: id } })).toBe(1);
    });

    it("deactivation blocks login and refresh; admins cannot change themselves; CUSTOMER is not a staff role", async () => {
      const adminId = await makeAdmin();
      const t = await register();
      await staffCtl.setActive({ actorId: adminId, userId: t.user!.id, active: false });
      await expect(codeOf(authCtl.login({ identifier: t.user!.phone, password: "secret123" }))).resolves.toBe(status.PERMISSION_DENIED);
      await expect(codeOf(authCtl.refresh({ refreshToken: t.refreshToken }))).resolves.toBe(status.UNAUTHENTICATED);
      expect((await prisma.db.auditLog.findFirstOrThrow({ where: { entityId: t.user!.id } })).action).toBe("staff.set_active");

      await expect(codeOf(staffCtl.setRole({ actorId: adminId, userId: adminId, role: "SUPPORT_AGENT" }))).resolves.toBe(status.FAILED_PRECONDITION);
      await expect(codeOf(staffCtl.setRole({ actorId: adminId, userId: t.user!.id, role: "CUSTOMER" }))).resolves.toBe(status.INVALID_ARGUMENT);
      await expect(codeOf(staffCtl.setActive({ actorId: adminId, userId: "00000000-0000-7000-8000-000000000000", active: true }))).resolves.toBe(
        status.NOT_FOUND,
      );
    });
  });
});
