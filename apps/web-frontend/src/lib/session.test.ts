import { afterEach, describe, expect, it, vi } from "vitest";

const { jar, redirect } = vi.hoisted(() => ({
  jar: { names: new Set<string>(), has: (n: string) => jar.names.has(n), toString: () => "" },
  redirect: vi.fn(() => {
    throw new Error("NEXT_REDIRECT");
  }),
}));
vi.mock("next/headers", () => ({ cookies: async () => jar }));
vi.mock("next/navigation", () => ({ redirect, unstable_rethrow: () => undefined }));
vi.mock("react", () => ({ cache: <F,>(f: F) => f }));

import { getSession, requireUser } from "./session";

const answer = (status: number) => vi.stubGlobal("fetch", vi.fn(async () => new Response(status === 200 ? '{"user":{"id":"u1"}}' : "{}", { status })));
const signedIn = (refresh = false) => (jar.names = new Set(["access_token", ...(refresh ? ["refresh_token"] : [])]));

describe("getSession / requireUser: an unreadable session is not a signed-out one", () => {
  afterEach(() => vi.unstubAllGlobals());
  vi.spyOn(console, "error").mockImplementation(() => undefined);

  it("no access cookie: signed out without asking the gateway", async () => {
    jar.names = new Set();
    const f = vi.fn();
    vi.stubGlobal("fetch", f);
    expect(await getSession()).toEqual({ user: null, canRefresh: false });
    expect(f).not.toHaveBeenCalled();
  });

  it.each([401, 403, 404])("%i from /auth/me: signed out, and requireUser redirects to sign-in", async (status) => {
    signedIn();
    answer(status);
    expect(await getSession()).toEqual({ user: null, canRefresh: false });
    await expect(requireUser("/account")).rejects.toThrow("NEXT_REDIRECT");
    expect(redirect).toHaveBeenLastCalledWith("/sign-in?next=%2Faccount");
  });

  it("401 with a refresh cookie: requireUser waits for the client refresh (null), no redirect", async () => {
    signedIn(true);
    answer(401);
    redirect.mockClear();
    expect(await requireUser("/account")).toBeNull();
    expect(redirect).not.toHaveBeenCalled();
  });

  it.each([429, 500, 503, 504])("%i from /auth/me: unavailable, and requireUser throws into error.tsx", async (status) => {
    signedIn(true);
    answer(status);
    expect(await getSession()).toEqual({ user: null, canRefresh: true, unavailable: true });
    await expect(requireUser("/account")).rejects.toThrow("auth unavailable");
  });

  it("network failure: unavailable", async () => {
    signedIn();
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("fetch failed"))));
    expect((await getSession()).unavailable).toBe(true);
  });
});
