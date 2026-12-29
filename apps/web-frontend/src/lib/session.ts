import { ACCESS_COOKIE, type AuthUser, type AuthUserResponse, REFRESH_COOKIE } from "@repo/contracts";
import { cookies } from "next/headers";
import { redirect, unstable_rethrow } from "next/navigation";
import { cache } from "react";

// Server-side gateway URL (inside Docker the browser URL is not reachable from the Next server).
export const API_INTERNAL_URL = process.env.API_INTERNAL_URL || process.env.NEXT_PUBLIC_API_URL || "http://localhost:8080/api";

/**
 * Server-side calls to the gateway give up after this long (it answers 504 itself at its gRPC deadline, 15 s; 30 s on a
 * slow dev network): a page then shows its error state instead of hanging on its loading placeholder.
 */
export const SERVER_FETCH_TIMEOUT_MS = 35_000;

export interface Session {
  user: AuthUser | null;
  /** No valid access token, but a refresh cookie exists: the client refreshes (single-flight) and re-renders. */
  canRefresh: boolean;
  /** /auth/me did not answer (5xx, timeout, network): the user is unknown, not signed out. */
  unavailable?: boolean;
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
    const res = await fetch(`${API_INTERNAL_URL}/auth/me`, {
      headers: { cookie: jar.toString() },
      cache: "no-store",
      signal: AbortSignal.timeout(SERVER_FETCH_TIMEOUT_MS),
    });
    if (res.ok) return { user: ((await res.json()) as AuthUserResponse).user, canRefresh };
    // A 4xx is an answer about this token (expired, invalid, or its user no longer exists: 404), so signed out;
    // only "try again later" answers (408, 429, 5xx) leave the user unknown.
    if (res.status < 500 && res.status !== 408 && res.status !== 429) return { user: null, canRefresh };
    console.error(`session read failed: ${res.status}`);
  } catch (e) {
    unstable_rethrow(e); // Next's own interruptions (e.g. the prerender pass ending) are not outages
    console.error("session read failed", e);
  }
  // The storefront renders signed out; protected sections fail into their error page (requireUser).
  return { user: null, canRefresh, unavailable: true };
});

/**
 * For protected layouts. Signed out -> sign-in (proxy.ts already redirected cookie-less requests with the exact
 * return URL). Returns null while the client refreshes the session: render a "loading" state, not the page.
 */
export async function requireUser(section: string): Promise<AuthUser | null> {
  const { user, canRefresh, unavailable } = await getSession();
  // Not "signed out": waiting for a client refresh would show the loading state forever. error.tsx offers a retry.
  if (unavailable) throw new Error("The session could not be read (auth unavailable)");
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
  const res = await fetch(`${API_INTERNAL_URL}${path}`, {
    headers: { cookie: jar.toString() },
    cache: "no-store",
    signal: AbortSignal.timeout(SERVER_FETCH_TIMEOUT_MS),
  });
  if (res.status === 400 || res.status === 404) return null;
  if (!res.ok) throw new Error(`GET ${path} failed: ${res.status}`);
  return res.json() as Promise<T>;
}
