import { describe, expect, it } from "vitest";
import { canOpen, findNavItem, isStaff, navFor, type NavItem } from "./admin-nav";

const hrefs = (items: NavItem[]): string[] => items.flatMap((i) => [i.href, ...(i.children ? hrefs(i.children) : [])]);

describe("admin menu per role (§11.6)", () => {
  it("ADMIN sees everything, including Settings > Staff", () => {
    const h = hrefs(navFor("ADMIN"));
    expect(h).toEqual(expect.arrayContaining(["/admin", "/admin/orders", "/admin/inventory", "/admin/staff", "/admin/audit", "/admin/support"]));
  });

  it("SUPPORT_AGENT sees no inventory, books, shipping or settings items", () => {
    const h = hrefs(navFor("SUPPORT_AGENT"));
    expect(h).toEqual(expect.arrayContaining(["/admin", "/admin/orders", "/admin/customers", "/admin/support", "/admin/notifications"]));
    for (const hidden of ["/admin/products", "/admin/inventory", "/admin/imports", "/admin/categories", "/admin/shipping", "/admin/staff", "/admin/audit"]) {
      expect(h).not.toContain(hidden);
    }
  });

  it("INVENTORY_MANAGER sees books + inventory but not customers, messages, shipping or staff", () => {
    const h = hrefs(navFor("INVENTORY_MANAGER"));
    expect(h).toEqual(expect.arrayContaining(["/admin/products", "/admin/inventory", "/admin/imports"]));
    for (const hidden of ["/admin/customers", "/admin/support", "/admin/staff", "/admin/promotions", "/admin/shipping"]) expect(h).not.toContain(hidden);
  });

  it("shipping manager: ADMIN only, a real page", () => {
    expect(canOpen("ADMIN", "/admin/shipping")).toBe(true);
    for (const role of ["INVENTORY_MANAGER", "SUPPORT_AGENT", "CUSTOMER"] as const) expect(canOpen(role, "/admin/shipping")).toBe(false);
    expect(findNavItem("/admin/shipping")?.phase).toBeUndefined();
  });

  it("CUSTOMER sees nothing and is not staff", () => {
    expect(navFor("CUSTOMER")).toEqual([]);
    expect(isStaff("CUSTOMER")).toBe(false);
    expect(isStaff("SUPPORT_AGENT")).toBe(true);
  });

  it("book, category, inventory and import pages: inventory managers and admins only", () => {
    for (const href of ["/admin/products", "/admin/categories", "/admin/inventory", "/admin/imports"]) {
      expect(canOpen("ADMIN", href)).toBe(true);
      expect(canOpen("INVENTORY_MANAGER", href)).toBe(true);
      expect(canOpen("SUPPORT_AGENT", href)).toBe(false);
      expect(canOpen("CUSTOMER", href)).toBe(false);
      expect(findNavItem(href)?.phase).toBeUndefined(); // real pages, not the placeholder
    }
  });

  it("Phase 9 pages: orders for all staff, customers for admin + support, audit for admin; real pages", () => {
    for (const role of ["ADMIN", "INVENTORY_MANAGER", "SUPPORT_AGENT"] as const) expect(canOpen(role, "/admin/orders")).toBe(true);
    expect([canOpen("ADMIN", "/admin/customers"), canOpen("SUPPORT_AGENT", "/admin/customers"), canOpen("INVENTORY_MANAGER", "/admin/customers")]).toEqual([true, true, false]);
    expect([canOpen("ADMIN", "/admin/audit"), canOpen("SUPPORT_AGENT", "/admin/audit"), canOpen("INVENTORY_MANAGER", "/admin/audit")]).toEqual([true, false, false]);
    expect(canOpen("CUSTOMER", "/admin/orders")).toBe(false);
    for (const href of ["/admin/orders", "/admin/customers", "/admin/audit"]) expect(findNavItem(href)?.phase).toBeUndefined();
  });

  it("finds the deepest item for a path", () => {
    expect(findNavItem("/admin/inventory")?.key).toBe("inventory");
    expect(findNavItem("/admin/products")?.key).toBe("allBooks");
    expect(findNavItem("/admin/nope")).toBeUndefined();
  });
});
