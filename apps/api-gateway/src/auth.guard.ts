import {
  type CanActivate,
  createParamDecorator,
  type ExecutionContext,
  ForbiddenException,
  Injectable,
  SetMetadata,
  UnauthorizedException,
} from "@nestjs/common";
import { PATH_METADATA } from "@nestjs/common/constants";
import { Reflector } from "@nestjs/core";
import { ACCESS_COOKIE, CSRF_HEADER, REFRESH_COOKIE, type Role } from "@repo/contracts";
import { jwtVerify } from "jose";

/** What the guard puts on the request after verifying the access JWT. */
export interface AuthedUser {
  id: string;
  role: Role;
}

export interface HttpReq {
  method: string;
  secure?: boolean;
  headers: Record<string, string | string[] | undefined>;
  user?: AuthedUser;
  /** Client address (Express, with "trust proxy" behind Caddy). */
  ip?: string;
}

/** No login needed (CSRF still applies to non-GET requests). */
export const Public = () => SetMetadata("public", true);
/**
 * Guests allowed, the signed-in user recognised (the cart). A browser with no session at all is a guest; one with an
 * expired or invalid access cookie, or only a refresh cookie, gets 401 so it refreshes first (its cart is the user's).
 */
export const OptionalAuth = () => SetMetadata("optionalAuth", true);
/** Only these roles may call the route (403 otherwise). */
export const Roles = (...roles: Role[]) => SetMetadata("roles", roles);
/** Routes an invited staff member may use before replacing the temporary password. */
export const AllowPendingPasswordChange = () => SetMetadata("allowPendingPasswordChange", true);
export const CurrentUser = createParamDecorator((_: unknown, ctx: ExecutionContext) => ctx.switchToHttp().getRequest<HttpReq>().user!);

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export function readCookie(req: HttpReq, name: string): string | undefined {
  const header = req.headers.cookie;
  if (typeof header !== "string") return undefined;
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    // Our cookie values (JWT, base64url) never need URI-decoding.
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return undefined;
}

export interface CookieOpts {
  httpOnly: boolean;
  secure: boolean;
  sameSite: "lax";
  path: string;
  maxAge?: number;
}
export interface HttpRes {
  cookie(name: string, value: string, opts: CookieOpts): void;
  clearCookie(name: string, opts: CookieOpts): void;
}

// httpOnly + SameSite=Lax always; Secure on https or in production (local dev is plain http).
export const cookieOpts = (req: HttpReq): CookieOpts => ({
  httpOnly: true,
  secure: Boolean(req.secure) || process.env.NODE_ENV === "production",
  sameSite: "lax",
  path: "/",
});

let secret: Uint8Array | undefined;
export const accessSecret = () => {
  const s = process.env.JWT_ACCESS_SECRET;
  // Same rule as auth-service (which signs): production refuses a short key or the .env.example placeholder.
  if (!s || (process.env.NODE_ENV === "production" && (s.length < 32 || s.startsWith("change-me"))))
    throw new Error("JWT_ACCESS_SECRET must be set (32+ random chars in production)");
  return (secret ??= new TextEncoder().encode(s));
};

/** The access JWT (signature + expiry, R3), shared with the Socket.IO handshake. Throws when invalid. */
export async function verifyAccess(token: string): Promise<AuthedUser & { mustChangePassword: boolean; exp: number }> {
  const { payload } = await jwtVerify<{ role?: unknown; mcp?: unknown }>(token, accessSecret(), { algorithms: ["HS256"] });
  if (!payload.sub || typeof payload.role !== "string" || typeof payload.exp !== "number") throw new Error("Invalid session");
  return { id: payload.sub, role: payload.role as Role, mustChangePassword: payload.mcp === true, exp: payload.exp };
}

/**
 * Global guard, in order:
 * 1. CSRF: non-GET requests must carry the CSRF_HEADER (SameSite=Lax cookies cover the rest).
 * 2. @Public() routes stop here; @OptionalAuth() routes too when the browser has no session cookie at all.
 * 3. Access JWT from the httpOnly cookie, verified locally (signature + expiry, R3). No call to auth-service.
 * 4. Pending password change (invited staff): only routes marked @AllowPendingPasswordChange().
 * 5. @Roles(...).
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<HttpReq>();
    const meta = <T>(key: string) => this.reflector.getAllAndOverride<T | undefined>(key, [ctx.getHandler(), ctx.getClass()]);

    if (!SAFE_METHODS.has(req.method) && !req.headers[CSRF_HEADER])
      throw new ForbiddenException(`Missing ${CSRF_HEADER} header`, "CSRF_HEADER_MISSING");
    if (meta<boolean>("public")) return true;

    const token = readCookie(req, ACCESS_COOKIE);
    if (!token && meta<boolean>("optionalAuth") && !readCookie(req, REFRESH_COOKIE)) return true; // a guest
    if (!token) throw new UnauthorizedException("Not signed in", "UNAUTHENTICATED");
    let session: Awaited<ReturnType<typeof verifyAccess>>;
    try {
      session = await verifyAccess(token);
    } catch {
      throw new UnauthorizedException("Session expired or invalid", "UNAUTHENTICATED");
    }
    req.user = { id: session.id, role: session.role };

    if (session.mustChangePassword && !meta<boolean>("allowPendingPasswordChange"))
      throw new ForbiddenException("Change your temporary password first", "PASSWORD_CHANGE_REQUIRED");

    const roles = meta<Role[]>("roles");
    // Default-deny for staff APIs: an /admin controller that forgot @Roles() is closed, not open to customers.
    const path = String(Reflect.getMetadata(PATH_METADATA, ctx.getClass()) ?? "").replace(/^\//, "");
    if (!roles && /^admin(\/|$)/.test(path)) throw new ForbiddenException("Your role cannot do this", "PERMISSION_DENIED");
    if (roles && !roles.includes(req.user.role)) throw new ForbiddenException("Your role cannot do this", "PERMISSION_DENIED");
    return true;
  }
}
