import type { ApiError } from "@repo/contracts";
import { CSRF_HEADER } from "@repo/contracts/constants";

// Browser -> gateway directly (same site: localhost:3000 -> localhost:8080, SameSite=Lax cookies, CORS with
// credentials). In production the gateway must be served from the same site, ideally the same host under /api.
const BASE = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8080/api";

export class ApiRequestError extends Error {
  constructor(
    readonly status: number,
    readonly body: ApiError,
  ) {
    super(body.error || `HTTP ${status}`);
  }
}

/**
 * A request still unanswered after this long is abandoned as a 504 (TIMEOUT), so no screen waits forever. Longer than
 * the gateway's own gRPC deadline (15 s; 30 s on a slow dev network), which answers 504 itself first.
 */
export const REQUEST_TIMEOUT_MS = 45_000;

/** The errors.* message key for a failed call: what the user can do about it, never the backend's English text. */
export type ErrorKey = "network" | "timeout" | "unavailable" | "storage" | "tooMany" | "forbidden" | "generic";
export function errorKey(e: unknown): ErrorKey {
  if (!(e instanceof ApiRequestError)) return "network";
  if (e.body.error === "STORAGE_UNAVAILABLE") return "storage";
  if (e.status === 504 || e.body.error === "TIMEOUT") return "timeout";
  if (e.status === 503) return "unavailable";
  if (e.status === 429 || e.body.error === "TOO_MANY_REQUESTS") return "tooMany";
  if (e.status === 403) return "forbidden";
  return "generic";
}

/** Public auth routes: a 401 there means "wrong credentials", not "access token expired". */
const NO_REFRESH = new Set(["/auth/login", "/auth/register", "/auth/refresh", "/auth/logout"]);

let refreshing: Promise<boolean> | null = null;

/**
 * Rotates the session cookies. Single-flight: refresh tokens rotate with reuse detection, so two concurrent
 * refreshes sign the user out. One shared promise per tab, plus a Web Lock so tabs take turns
 * (the next tab then sends the already-rotated cookie).
 */
export function refreshSession(): Promise<boolean> {
  refreshing ??= (async () => {
    const run = async () =>
      (await fetch(`${BASE}/auth/refresh`, { method: "POST", credentials: "include", headers: { [CSRF_HEADER]: "1" } })).ok;
    try {
      return await (globalThis.navigator?.locks ? navigator.locks.request("auth-refresh", run) : run());
    } catch {
      return false;
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

function goTo(path: string) {
  if (typeof window === "undefined") return;
  window.location.assign(path);
}

/**
 * Typed JSON call to the gateway. Sends cookies, adds the CSRF header on mutations, refreshes once on 401.
 * `guest`: the call also works signed out (the cart): when the refresh fails (it then clears the session cookies),
 * it is sent again as a guest instead of going to the sign-in page.
 */
export async function api<T = unknown>(
  path: string,
  init: { method?: string; body?: unknown; cache?: RequestCache; headers?: Record<string, string>; guest?: boolean } = {},
): Promise<T> {
  const method = init.method ?? "GET";
  const headers: Record<string, string> = { ...init.headers };
  if (method !== "GET" && method !== "HEAD") headers[CSRF_HEADER] = "1";
  if (init.body !== undefined) headers["content-type"] = "application/json";
  const send = () =>
    fetch(BASE + path, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      method,
      headers,
      credentials: "include",
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      // e.g. "no-store" for a public, browser-cacheable endpoint the admin must see fresh right after editing it
      ...(init.cache && { cache: init.cache }),
    });

  let res: Response;
  try {
    res = await send();
  } catch (e) {
    if (e instanceof DOMException && e.name === "TimeoutError")
      throw new ApiRequestError(504, { statusCode: 504, message: "Request timed out", error: "TIMEOUT" });
    throw e;
  }
  if (res.status === 401 && !NO_REFRESH.has(path)) {
    if ((await refreshSession()) || init.guest) res = await send().catch((e) => {
      throw e instanceof DOMException && e.name === "TimeoutError" ? new ApiRequestError(504, { statusCode: 504, message: "Request timed out", error: "TIMEOUT" }) : e;
    });
    else {
      goTo(`/sign-in?next=${encodeURIComponent(location.pathname + location.search)}`);
    }
  }
  // JSON, except file downloads (e.g. the import template), which come back as a Blob
  if (res.ok) return (res.status === 204 ? undefined : res.headers.get("content-type")?.includes("json") === false ? await res.blob() : await res.json()) as T;

  const body: ApiError = await res
    .json()
    .catch(() => ({ statusCode: res.status, message: res.statusText, error: res.status === 429 ? "TOO_MANY_REQUESTS" : "UNKNOWN" }));
  if (res.status === 429) body.error = "TOO_MANY_REQUESTS"; // throttler body has no stable code
  if (body.error === "PASSWORD_CHANGE_REQUIRED") goTo("/change-password");
  throw new ApiRequestError(res.status, body);
}

/** Revokes the refresh-token family and clears the cookies, then reloads on the home page. */
export async function signOut() {
  await api("/auth/logout", { method: "POST" }).catch(() => undefined);
  goTo("/");
}

/**
 * Return URL guard (open redirect): only same-origin paths. Control characters and backslashes are rejected
 * first (browsers strip/normalise them, so "/\t/evil.com" becomes "//evil.com"), then the value is resolved
 * against a fixed origin and must stay on it. No window: also runs on the server.
 */
export function safeNext(next: string | null | undefined, fallback = "/"): string {
  if (!next || !next.startsWith("/") || /[\x00-\x1f\\]/.test(next)) return fallback;
  const base = "http://same.invalid";
  try {
    const url = new URL(next, base);
    const out = url.pathname + url.search + url.hash;
    // Normalisation can yield a protocol-relative path ("/.//evil.com" -> "//evil.com"): check the result too.
    return url.origin === base && !out.startsWith("//") ? out : fallback;
  } catch {
    return fallback;
  }
}
