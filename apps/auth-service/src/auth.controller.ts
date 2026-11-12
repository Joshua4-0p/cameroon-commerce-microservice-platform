import { randomUUID } from "node:crypto";
import { Controller } from "@nestjs/common";
import { GrpcMethod, RpcException } from "@nestjs/microservices";
import { status } from "@grpc/grpc-js";
import { Prisma, type User as DbUser } from "@repo/database";
import { changePasswordSchema, loginSchema, registerSchema, updateMeSchema, type z } from "@repo/contracts";
import { auth } from "@repo/proto";
import { PrismaService } from "@repo/service-kit";
import {
  accessTtl,
  DUMMY_HASH,
  hashPassword,
  newRefreshToken,
  refreshTtl,
  sha256,
  signAccessToken,
  verifyPassword,
} from "./crypto";

type Tx = Prisma.TransactionClient;

export const rpcError = (code: status, message: string) => new RpcException({ code, message });

/** Same zod schemas as the gateway: the service does not trust its callers' validation. */
export function parse<S extends z.ZodType>(schema: S, data: unknown): z.output<S> {
  const r = schema.safeParse(data);
  if (!r.success) throw rpcError(status.INVALID_ARGUMENT, r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  return r.data;
}

export const toUser = (u: DbUser): auth.User => ({
  id: u.id,
  phone: u.phone,
  email: u.email ?? undefined,
  fullName: u.fullName,
  role: u.role,
  locale: u.locale,
  isActive: u.isActive,
  mustChangePassword: u.mustChangePassword,
});

const unauthenticated = (message = "Invalid credentials") => rpcError(status.UNAUTHENTICATED, message);

/** Revokes every live refresh token of a user (password change, role change, deactivation). */
export const revokeAllSessions = (db: Tx, userId: string) =>
  db.refreshToken.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });

@Controller()
export class AuthController
  implements
    Pick<
      auth.AuthServiceController,
      "register" | "login" | "refresh" | "logout" | "getUser" | "updateMe" | "changePassword"
    >
{
  constructor(private readonly prisma: PrismaService) {}

  /** Access JWT + a new refresh token; `family` continues a rotation chain, otherwise a new one starts. */
  private async issue(user: DbUser, db: Tx = this.prisma.db, family: string = randomUUID()): Promise<auth.AuthTokens> {
    const refreshToken = newRefreshToken();
    await db.refreshToken.create({
      data: { userId: user.id, tokenHash: sha256(refreshToken), family, expiresAt: new Date(Date.now() + refreshTtl() * 1000) },
    });
    return {
      accessToken: await signAccessToken(user),
      refreshToken,
      user: toUser(user),
      accessMaxAge: accessTtl(),
      refreshMaxAge: refreshTtl(),
    };
  }

  @GrpcMethod(auth.AUTH_SERVICE_NAME)
  async register(req: auth.RegisterRequest): Promise<auth.AuthTokens> {
    const input = parse(registerSchema, req);
    const passwordHash = await hashPassword(input.password);
    try {
      return await this.prisma.db.$transaction(async (tx) => {
        const user = await tx.user.create({
          data: { phone: input.phone, email: input.email, fullName: input.fullName, locale: input.locale, passwordHash },
        });
        return this.issue(user, tx);
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002")
        throw rpcError(status.ALREADY_EXISTS, "An account with this phone or email already exists");
      throw e;
    }
  }

  @GrpcMethod(auth.AUTH_SERVICE_NAME)
  async login(req: auth.LoginRequest): Promise<auth.AuthTokens> {
    const { identifier, password } = parse(loginSchema, req);
    const user = await this.prisma.db.user.findUnique({
      where: identifier.includes("@") ? { email: identifier } : { phone: identifier },
    });
    const ok = await verifyPassword(user?.passwordHash ?? DUMMY_HASH, password);
    if (!user || !ok) throw unauthenticated();
    if (!user.isActive) throw rpcError(status.PERMISSION_DENIED, "This account is deactivated");
    return this.issue(user);
  }

  /**
   * Rotation with reuse detection (R3): each refresh token works once. Presenting an already
   * rotated (revoked) token means it leaked, so the whole family is revoked.
   */
  @GrpcMethod(auth.AUTH_SERVICE_NAME)
  async refresh(req: auth.RefreshRequest): Promise<auth.AuthTokens> {
    const db = this.prisma.db;
    const row = req.refreshToken
      ? await db.refreshToken.findUnique({ where: { tokenHash: sha256(req.refreshToken) }, include: { user: true } })
      : null;
    if (!row) throw unauthenticated("Invalid refresh token");
    const revokeFamily = () =>
      db.refreshToken.updateMany({ where: { family: row.family, revokedAt: null }, data: { revokedAt: new Date() } });

    if (row.revokedAt) {
      await revokeFamily();
      throw unauthenticated("Refresh token reuse detected; session revoked");
    }
    if (row.expiresAt <= new Date()) throw unauthenticated("Refresh token expired");
    if (!row.user.isActive) {
      await revokeFamily();
      throw rpcError(status.PERMISSION_DENIED, "This account is deactivated");
    }
    // Conditional update: of two concurrent refreshes with the same token, only one wins. The loser
    // presented an already-used token, which is reuse like any other: revoke the family (incl. the winner's new token).
    const tokens = await db.$transaction(async (tx) => {
      const { count } = await tx.refreshToken.updateMany({ where: { id: row.id, revokedAt: null }, data: { revokedAt: new Date() } });
      return count === 0 ? null : this.issue(row.user, tx, row.family);
    });
    if (tokens) return tokens;
    await revokeFamily();
    throw unauthenticated("Refresh token reuse detected; session revoked");
  }

  @GrpcMethod(auth.AUTH_SERVICE_NAME)
  async logout(req: auth.RefreshRequest): Promise<auth.Empty> {
    if (!req.refreshToken) return {};
    const row = await this.prisma.db.refreshToken.findUnique({ where: { tokenHash: sha256(req.refreshToken) } });
    if (row)
      await this.prisma.db.refreshToken.updateMany({ where: { family: row.family, revokedAt: null }, data: { revokedAt: new Date() } });
    return {};
  }

  @GrpcMethod(auth.AUTH_SERVICE_NAME)
  async getUser(req: auth.GetUserRequest): Promise<auth.User> {
    const user = req.id ? await this.prisma.db.user.findUnique({ where: { id: req.id } }) : null;
    if (!user) throw rpcError(status.NOT_FOUND, "User not found");
    return toUser(user);
  }

  @GrpcMethod(auth.AUTH_SERVICE_NAME)
  async updateMe(req: auth.UpdateMeRequest): Promise<auth.User> {
    const { locale } = parse(updateMeSchema, req);
    await this.getUser({ id: req.userId });
    return toUser(await this.prisma.db.user.update({ where: { id: req.userId }, data: { locale } }));
  }

  /** Also clears the invited-staff "must change password" flag; every other session is signed out. */
  @GrpcMethod(auth.AUTH_SERVICE_NAME)
  async changePassword(req: auth.ChangePasswordRequest): Promise<auth.AuthTokens> {
    const { currentPassword, newPassword } = parse(changePasswordSchema, req);
    const user = req.userId ? await this.prisma.db.user.findUnique({ where: { id: req.userId } }) : null;
    if (!user) throw rpcError(status.NOT_FOUND, "User not found");
    if (!(await verifyPassword(user.passwordHash, currentPassword))) throw rpcError(status.INVALID_ARGUMENT, "currentPassword: is incorrect"); // not 401: clients refresh on 401
    if (newPassword === currentPassword) throw rpcError(status.INVALID_ARGUMENT, "newPassword: must differ from the current password");
    const passwordHash = await hashPassword(newPassword);
    return this.prisma.db.$transaction(async (tx) => {
      await revokeAllSessions(tx, user.id);
      const updated = await tx.user.update({ where: { id: user.id }, data: { passwordHash, mustChangePassword: false } });
      return this.issue(updated, tx);
    });
  }
}
