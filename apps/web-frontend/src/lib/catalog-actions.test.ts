import { beforeEach, describe, expect, it, vi } from "vitest";

const { getSession, updateTag } = vi.hoisted(() => ({ getSession: vi.fn(), updateTag: vi.fn() }));
vi.mock("./session", () => ({ getSession }));
vi.mock("next/cache", () => ({ updateTag, cacheLife: vi.fn(), cacheTag: vi.fn() }));

import { revalidateCatalog } from "./catalog-actions";

const as = (role?: string) => getSession.mockResolvedValue({ user: role ? { role } : null, canRefresh: false });

describe("revalidateCatalog (admin -> storefront cache)", () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([undefined, "CUSTOMER", "SUPPORT_AGENT"])("refuses %s", async (role) => {
    as(role);
    await expect(revalidateCatalog({ productSlug: "x" })).rejects.toThrow("FORBIDDEN");
    expect(updateTag).not.toHaveBeenCalled();
  });

  it("expires the lists and the book for a catalogue editor", async () => {
    as("INVENTORY_MANAGER");
    await revalidateCatalog({ productSlug: "le-petit-prince-2" });
    expect(updateTag.mock.calls.flat()).toEqual(["products", "product:le-petit-prince-2"]);
  });

  it("expires the category tree after a category change", async () => {
    as("ADMIN");
    await revalidateCatalog({ categories: true });
    expect(updateTag.mock.calls.flat()).toEqual(["products", "categories"]);
  });

  it("rejects a malformed slug", async () => {
    as("ADMIN");
    await expect(revalidateCatalog({ productSlug: "../x" })).rejects.toThrow("INVALID_SLUG");
    expect(updateTag).not.toHaveBeenCalled();
  });
});
