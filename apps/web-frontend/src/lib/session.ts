import { ACCESS_COOKIE, type AuthUser, type AuthUserResponse, REFRESH_COOKIE } from "@repo/contracts";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";

// Server-side gateway URL (inside Docker the browser URL is not reachable from the Next server).
export const API_INTERNAL_URL = process.env.API_INTERNAL_URL || process.env.NEXT_PUBLIC_API_URL || "http://localhost:8080/api";

export interface Session {
  user: AuthUser | null;
  /** No valid access token, but a refresh cookie exists: the client refreshes (single-flight) and re-renders. */
  canRefresh: boolean;
}

/**
 * Current user, read once per request (React cache) by forwarding the browser's cookies to GET /auth/me.
 * Server Components cannot set cookies, so an expired access token is refreshed by the client (SessionProvider).
 */
export const getSession = cache(async (): Promise<Session> => {
  const jar = await cookies();
  const canRefresh = jar.has(REFRESH_COOKIE);
  if (!jar.has(ACCESS_COOKIE)) return { user: null, canRefresh };
  try {
    const res = await fetch(`${API_INTERNAL_URL}/auth/me`, { headers: { cookie: jar.toString() }, cache: "no-store" });
    if (res.ok) return { user: ((await res.json()) as AuthUserResponse).user, canRefresh };
  } catch (e) {
    console.error("session read failed", e);
  }
  return { user: null, canRefresh };
});

/**
 * For protected layouts. Signed out -> sign-in (proxy.ts already redirected cookie-less requests with the exact
 * return URL). Returns null while the client refreshes the session: render a "loading" state, not the page.
 */
export async function requireUser(section: string): Promise<AuthUser | null> {
  const { user, canRefresh } = await getSession();
  if (!user) {
    if (canRefresh) return null;
    redirect(`/sign-in?next=${encodeURIComponent(section)}`);
  }
  if (user.mustChangePassword) redirect("/change-password");
  return user;
}

/** GET on the gateway as the signed-in user (cookies forwarded). null on 400/404 (not found, or not yours); throws otherwise. */
export async function gatewayGet<T>(path: string): Promise<T | null> {
  const jar = await cookies();
  const res = await fetch(`${API_INTERNAL_URL}${path}`, { headers: { cookie: jar.toString() }, cache: "no-store" });
  if (res.status === 400 || res.status === 404) return null;
  if (!res.ok) throw new Error(`GET ${path} failed: ${res.status}`);
  return res.json() as Promise<T>;
}
