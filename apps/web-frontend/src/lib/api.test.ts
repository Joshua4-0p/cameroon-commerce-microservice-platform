import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, ApiRequestError, refreshSession, safeNext } from "./api";

const json = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

let fetchMock: ReturnType<typeof vi.fn>;
let assign: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn();
  assign = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("window", { location: { assign } });
  vi.stubGlobal("location", { pathname: "/account", search: "?tab=1" });
});
afterEach(() => vi.unstubAllGlobals());

const calls = (suffix: string) => fetchMock.mock.calls.filter(([url]) => String(url).endsWith(suffix));

describe("api client", () => {
  it("sends credentials; CSRF header on mutations only", async () => {
    fetchMock.mockImplementation(async () => json(200, { ok: true }));
    await api("/auth/me");
    await api("/auth/me", { method: "PATCH", body: { locale: "en" } });
    const [, get] = fetchMock.mock.calls[0];
    const [, patch] = fetchMock.mock.calls[1];
    expect(get.credentials).toBe("include");
    expect(get.headers["x-csrf"]).toBeUndefined();
    expect(patch.headers["x-csrf"]).toBe("1");
    expect(patch.headers["content-type"]).toBe("application/json");
    expect(patch.body).toBe('{"locale":"en"}');
  });

  it("a file download (non-JSON body) comes back as a Blob, bytes intact (the CSV BOM)", async () => {
    fetchMock.mockImplementation(async () => new Response("﻿book_handle,title\r\n", { headers: { "content-type": "text/csv; charset=utf-8" } }));
    const blob = await api<Blob>("/admin/imports/template");
    expect(blob).toBeInstanceOf(Blob);
    expect([...new Uint8Array(await blob.arrayBuffer()).slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  });

  it("single-flight: concurrent 401s share ONE refresh, then each request retries once", async () => {
    let refreshed = false;
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith("/auth/refresh")) {
        await new Promise((r) => setTimeout(r, 10));
        refreshed = true;
        return json(200, { user: {} });
      }
      return refreshed ? json(200, { url }) : json(401, { statusCode: 401, error: "UNAUTHENTICATED", message: "" });
    });

    const results = await Promise.all([api("/a"), api("/b"), api("/c")]);

    expect(calls("/auth/refresh")).toHaveLength(1);
    expect(calls("/auth/refresh")[0][1].headers["x-csrf"]).toBe("1");
    expect(calls("/a")).toHaveLength(2);
    expect(results.map((r) => (r as { url: string }).url.slice(-2))).toEqual(["/a", "/b", "/c"]);

    // the next 401 starts a new refresh (the shared promise is released)
    refreshed = false;
    await api("/d");
    expect(calls("/auth/refresh")).toHaveLength(2);
  });

  it("failed refresh sends the user to sign-in with the return URL and throws", async () => {
    fetchMock.mockImplementation(async () => json(401, { statusCode: 401, error: "UNAUTHENTICATED", message: "" }));
    await expect(api("/admin/staff")).rejects.toMatchObject({ status: 401 });
    expect(assign).toHaveBeenCalledWith("/sign-in?next=%2Faccount%3Ftab%3D1");
    expect(calls("/admin/staff")).toHaveLength(1); // no retry without a new session
  });

  it("guest calls (the cart): a failed refresh sends the call again as a guest, no trip to sign-in", async () => {
    fetchMock.mockImplementation(async (url: string) =>
      url.endsWith("/auth/refresh") ? json(401, { statusCode: 401, error: "UNAUTHENTICATED", message: "" }) : calls("/cart").length > 1 ? json(200, { items: [] }) : json(401, {}),
    );
    await expect(api("/cart", { guest: true })).resolves.toEqual({ items: [] });
    expect(calls("/cart")).toHaveLength(2);
    expect(assign).not.toHaveBeenCalled();
  });

  it("sends extra headers (the checkout's Idempotency-Key)", async () => {
    fetchMock.mockResolvedValue(json(201, {}));
    await api("/checkout", { method: "POST", body: {}, headers: { "idempotency-key": "k-1234567890abcdef" } });
    expect(fetchMock.mock.calls[0][1].headers).toMatchObject({ "idempotency-key": "k-1234567890abcdef", "x-csrf": "1" });
  });

  it("never refreshes on public auth routes (401 = wrong credentials)", async () => {
    fetchMock.mockResolvedValue(json(401, { statusCode: 401, error: "UNAUTHENTICATED", message: "Invalid credentials" }));
    const err = (await api("/auth/login", { method: "POST", body: {} }).catch((e: unknown) => e)) as ApiRequestError;
    expect(err).toBeInstanceOf(ApiRequestError);
    expect(err.body.error).toBe("UNAUTHENTICATED");
    expect(calls("/auth/refresh")).toHaveLength(0);
  });

  it("routes PASSWORD_CHANGE_REQUIRED to the change-password screen; 429 gets a stable code", async () => {
    fetchMock.mockResolvedValueOnce(json(403, { statusCode: 403, error: "PASSWORD_CHANGE_REQUIRED", message: "" }));
    await expect(api("/admin/staff")).rejects.toBeInstanceOf(ApiRequestError);
    expect(assign).toHaveBeenCalledWith("/change-password");

    fetchMock.mockResolvedValueOnce(json(429, { statusCode: 429, message: "ThrottlerException: Too Many Requests" }));
    await expect(api("/auth/login", { method: "POST" })).rejects.toMatchObject({ body: { error: "TOO_MANY_REQUESTS" } });
  });

  it("refreshSession reports failure instead of throwing on network errors", async () => {
    fetchMock.mockRejectedValue(new TypeError("network"));
    await expect(refreshSession()).resolves.toBe(false);
  });

  it("safeNext only allows same-origin paths", () => {
    expect(safeNext("/account/orders?x=1#y")).toBe("/account/orders?x=1#y");
    for (const bad of ["//evil.com", "/\\evil.com", "/\t/evil.com", "/\n/evil.com", "https://evil.com", "javascript:alert(1)", "/.//evil.com", "/a/..//evil.com"]) {
      expect(safeNext(bad)).toBe("/");
    }
    expect(safeNext(null, "/admin")).toBe("/admin");
    expect(safeNext("/checkout")).toBe("/checkout"); // back to checkout after sign-in / sign-up
  });
});

describe("errorKey (T10b): what the user can do about a failed call", () => {
  const e = (status: number, error = "X") => new ApiRequestError(status, { statusCode: status, message: "m", error });
  it("maps network, timeout, outage, storage, rate limit and access", async () => {
    const { errorKey } = await import("./api");
    expect(errorKey(new TypeError("Failed to fetch"))).toBe("network");
    expect(errorKey(e(504, "DEADLINE_EXCEEDED"))).toBe("timeout");
    expect(errorKey(e(504, "TIMEOUT"))).toBe("timeout");
    expect(errorKey(e(503, "STORAGE_UNAVAILABLE"))).toBe("storage");
    expect(errorKey(e(503, "UNAVAILABLE"))).toBe("unavailable");
    expect(errorKey(e(429, "Too Many Requests"))).toBe("tooMany");
    expect(errorKey(e(403, "PERMISSION_DENIED"))).toBe("forbidden");
    expect(errorKey(e(500, "INTERNAL"))).toBe("generic");
  });
  it("a read is retried once, only when another try may help", async () => {
    const { retryRead } = await import("@/components/providers");
    expect(retryRead(0, new TypeError("Failed to fetch"))).toBe(true);
    expect(retryRead(0, e(503))).toBe(true);
    expect(retryRead(1, e(503))).toBe(false);
    expect(retryRead(0, e(504, "TIMEOUT"))).toBe(false);
    expect(retryRead(0, e(404))).toBe(false);
  });
});
