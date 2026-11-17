import type { Role, StaffRole } from "@repo/contracts";
import { BookOpen, Bell, House, MessageSquare, Settings, ShoppingCart, Tag, Truck, Users, type LucideIcon } from "lucide-react";

// §11.6 sidebar, filtered by role. `key` is the message key under "adminNav"; `phase` = when the page arrives
// (the catch-all placeholder page says so until then). The gateway enforces the same roles on the APIs.
export interface NavItem {
  key: string;
  href: string;
  roles: readonly StaffRole[];
  icon?: LucideIcon;
  phase?: number;
  children?: NavItem[];
}

const ALL: readonly StaffRole[] = ["ADMIN", "INVENTORY_MANAGER", "SUPPORT_AGENT"];
const STOCK: readonly StaffRole[] = ["ADMIN", "INVENTORY_MANAGER"];
const SUPPORT: readonly StaffRole[] = ["ADMIN", "SUPPORT_AGENT"];
const ADMIN: readonly StaffRole[] = ["ADMIN"];

export const ADMIN_NAV: NavItem[] = [
  { key: "home", href: "/admin", roles: ALL, icon: House },
  { key: "orders", href: "/admin/orders", roles: ALL, icon: ShoppingCart, phase: 5 },
  { key: "customers", href: "/admin/customers", roles: SUPPORT, icon: Users, phase: 9 },
  {
    key: "books",
    href: "/admin/products",
    roles: STOCK,
    icon: BookOpen,
    children: [
      { key: "allBooks", href: "/admin/products", roles: STOCK },
      { key: "categories", href: "/admin/categories", roles: STOCK },
      { key: "inventory", href: "/admin/inventory", roles: STOCK },
      { key: "import", href: "/admin/imports", roles: STOCK },
    ],
  },
  // Delivery fees are money the customer pays: ADMIN only (the gateway refuses the inventory manager too).
  { key: "shipping", href: "/admin/shipping", roles: ADMIN, icon: Truck },
  { key: "messages", href: "/admin/support", roles: SUPPORT, icon: MessageSquare, phase: 8 },
  { key: "promotions", href: "/admin/promotions", roles: ADMIN, icon: Tag, phase: 12 },
  { key: "notifications", href: "/admin/notifications", roles: ALL, icon: Bell, phase: 7 },
  {
    key: "settings",
    href: "/admin/staff",
    roles: ADMIN,
    icon: Settings,
    children: [
      { key: "staff", href: "/admin/staff", roles: ADMIN },
      { key: "audit", href: "/admin/audit", roles: ADMIN, phase: 9 },
    ],
  },
];

export const isStaff = (role: Role | undefined): role is StaffRole => !!role && role !== "CUSTOMER";

/** The items (and sub-items) this role may see. */
export function navFor(role: Role, items: NavItem[] = ADMIN_NAV): NavItem[] {
  return items
    .filter((i) => (i.roles as readonly string[]).includes(role))
    .map((i) => (i.children ? { ...i, children: navFor(role, i.children) } : i));
}

/** The nav entry for a path (the deepest match), used by the placeholder page and its role check. */
export function findNavItem(href: string, items: NavItem[] = ADMIN_NAV): NavItem | undefined {
  for (const i of items) {
    const child = i.children && findNavItem(href, i.children);
    if (child) return child;
    if (i.href === href) return i;
  }
}

/** Page-level role check with the same rule as the menu (real pages call forbidden() when false). */
export const canOpen = (role: Role, href: string) => !!findNavItem(href)?.roles.some((r) => r === role);
