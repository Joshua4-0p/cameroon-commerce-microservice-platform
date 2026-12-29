import type { AbstractIntlMessages } from "next-intl";

/**
 * Namespaces the client components outside /admin use (U1: the messages are serialised into every page's HTML).
 * The admin layout adds a provider with every message. messages.test.ts checks this list against the code.
 */
export const SHOP_NAMESPACES = [
  "addressForm",
  "addresses",
  "adminUi", // the confirmation dialog, also in the address book
  "auth",
  "cart",
  "catalog",
  "chat",
  "common", // loading labels, SessionPending
  "checkout",
  "errors",
  "fields",
  "footer",
  "header",
  "home",
  "locale",
  "orders",
  "payment",
  "shipping",
  "shopError",
] as const;

export const shopMessages = (all: AbstractIntlMessages): AbstractIntlMessages =>
  Object.fromEntries(SHOP_NAMESPACES.filter((k) => k in all).map((k) => [k, all[k]]));
