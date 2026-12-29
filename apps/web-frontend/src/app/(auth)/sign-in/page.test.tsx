import { expect, it, vi } from "vitest";

const { session, redirect } = vi.hoisted(() => ({
  session: { user: null as { role: string } | null, canRefresh: false },
  redirect: vi.fn((to: string) => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  }),
}));
vi.mock("next/navigation", () => ({ redirect }));
vi.mock("next-intl/server", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/lib/session", () => ({ getSession: async () => session }));
vi.mock("@/components/auth-forms", () => ({ SignInForm: "form" }));
vi.mock("@/components/ui/card", () => ({ Card: "div" }));

import SignInPage from "./page";

const open = (next?: string) => SignInPage({ searchParams: Promise.resolve(next ? { next } : {}) } as Parameters<typeof SignInPage>[0]);

it("a signed-in visitor is sent on: staff to /admin, customers to /account, anyone to a safe ?next=", async () => {
  session.user = { role: "INVENTORY_MANAGER" };
  await expect(open()).rejects.toThrow("NEXT_REDIRECT /admin");
  session.user = { role: "CUSTOMER" };
  await expect(open()).rejects.toThrow("NEXT_REDIRECT /account");
  await expect(open("/checkout")).rejects.toThrow("NEXT_REDIRECT /checkout");
});
