import { argon2, createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { SignJWT } from "jose";

// ---- Passwords: argon2id from node:crypto (S1), stored as a PHC string ----
// OWASP minimum: m=19 MiB, t=2, p=1.
const ARGON = { memory: 19456, passes: 2, parallelism: 1, tagLength: 32 };
const argon2Async = promisify(argon2);
const PHC = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([\w+/]+)\$([\w+/]+)$/;
const b64 = (b: Buffer) => b.toString("base64").replace(/=+$/, "");

export async function hashPassword(password: string): Promise<string> {
  const nonce = randomBytes(16);
  const tag = await argon2Async("argon2id", { message: password, nonce, ...ARGON });
  return `$argon2id$v=19$m=${ARGON.memory},t=${ARGON.passes},p=${ARGON.parallelism}$${b64(nonce)}$${b64(tag)}`;
}

export async function verifyPassword(hash: string, password: string): Promise<boolean> {
  const m = PHC.exec(hash);
  if (!m) return false;
  const expected = Buffer.from(m[5], "base64");
  const tag = await argon2Async("argon2id", {
    message: password,
    nonce: Buffer.from(m[4], "base64"),
    memory: Number(m[1]),
    passes: Number(m[2]),
    parallelism: Number(m[3]),
    tagLength: expected.length,
  });
  return timingSafeEqual(tag, expected);
}

/** Verified against when the user does not exist, so login timing does not reveal registered phones. */
export const DUMMY_HASH = "$argon2id$v=19$m=19456,t=2,p=1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

/** One-time password for invited staff: 12 chars, no look-alikes (0/O, 1/l/I). */
export function temporaryPassword(): string {
  const alphabet = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  return Array.from({ length: 12 }, () => alphabet[randomInt(alphabet.length)]).join("");
}

// ---- Tokens (R3) ----

/** "15m" | "30d" | "3600s" | "12h" -> seconds. */
export function ttlSeconds(value: string): number {
  const m = /^(\d+)([smhd])$/.exec(value.trim());
  if (!m) throw new Error(`Invalid TTL "${value}" (expected e.g. 15m, 30d)`);
  return Number(m[1]) * { s: 1, m: 60, h: 3600, d: 86400 }[m[2] as "s" | "m" | "h" | "d"];
}

export const accessTtl = () => ttlSeconds(process.env.JWT_ACCESS_TTL ?? "15m");
export const refreshTtl = () => ttlSeconds(process.env.JWT_REFRESH_TTL ?? "30d");

export function accessSecret(): Uint8Array {
  const s = process.env.JWT_ACCESS_SECRET;
  if (!s || (process.env.NODE_ENV === "production" && (s.length < 32 || s.startsWith("change-me"))))
    throw new Error("JWT_ACCESS_SECRET must be set (32+ random chars in production)");
  return new TextEncoder().encode(s);
}

/** HS256 access JWT, verified locally by the gateway. `mcp` = must change password. */
export function signAccessToken(user: { id: string; role: string; mustChangePassword: boolean }): Promise<string> {
  return new SignJWT({ role: user.role, ...(user.mustChangePassword && { mcp: true }) })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(user.id)
    .setIssuedAt()
    .setExpirationTime(`${accessTtl()}s`)
    .sign(accessSecret());
}

/** Refresh tokens are opaque random strings; only their SHA-256 is stored. */
export const newRefreshToken = () => randomBytes(32).toString("base64url");
export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
