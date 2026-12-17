// Admin notifications (Phase 7: S6, F13): the bell, its toasts and the notification centre. zod-free and React-free;
// the screens are components/admin/notification-bell.tsx and notification-centre.tsx. REST: T7a hand-off.
import type { NotificationPage, NotificationView } from "@repo/contracts";
import { NOTIFICATION_GROUPS, type NotificationGroup } from "@repo/contracts/constants";

/** TanStack Query keys: everything under NOTIFICATIONS is refetched when the socket (re)connects. */
export const NOTIFICATIONS = ["notifications"] as const;
export const BELL = [...NOTIFICATIONS, "bell"] as const;
export const CENTRE = [...NOTIFICATIONS, "centre"] as const;
/** The centre's tab counts: its own key, not under CENTRE (whose entries are infinite lists of pages). */
export const COUNTS = [...NOTIFICATIONS, "counts"] as const;
/** The dropdown shows the latest ones; the centre has the rest. */
export const BELL_SIZE = 10;

export type Bell = Pick<NotificationPage, "items" | "unread">;

/** A pushed notification: on top of the dropdown, +1 unread. A repeat (same id) changes nothing. */
export function bellPush(b: Bell | undefined, n: NotificationView): Bell | undefined {
  if (!b || b.items.some((i) => i.id === n.id)) return b; // not loaded yet: the first fetch brings it
  return { unread: b.unread + (n.readAt ? 0 : 1), items: [n, ...b.items].slice(0, BELL_SIZE) };
}

/** After POST /admin/notifications/read: those items (or all) are read; the count is the server's answer. */
export function bellRead(b: Bell | undefined, ids: readonly string[] | "all", unread: number, at: string): Bell | undefined {
  if (!b) return b;
  const hit = (n: NotificationView) => ids === "all" || ids.includes(n.id);
  return { unread, items: b.items.map((n) => (!n.readAt && hit(n) ? { ...n, readAt: at } : n)) };
}

/** Real-time toasts for new orders and payments (plan Phase 7); stock and imports only light up the bell. */
const TOASTED: readonly NotificationGroup[] = ["orders", "payments"];
export const toasts = (n: Pick<NotificationView, "type">) => TOASTED.some((g) => (NOTIFICATION_GROUPS[g] as readonly string[]).includes(n.type));

/** The group (centre tab, icon) of a notification type. */
export const groupOf = (type: string): NotificationGroup | undefined =>
  (Object.keys(NOTIFICATION_GROUPS) as NotificationGroup[]).find((g) => (NOTIFICATION_GROUPS[g] as readonly string[]).includes(type));

/** "99+" past 99 (the badge stays small). */
export const badgeCount = (n: number) => (n > 99 ? "99+" : String(n));

export interface CentreFilters {
  group?: NotificationGroup;
  unread?: boolean;
  /** Only notifications from the last N days (today = 1). */
  days?: number;
}
export const CENTRE_PAGE_SIZE = 50;

export function notificationsPath({ group, unread }: CentreFilters, limit: number, cursor?: string) {
  const qs = new URLSearchParams({ limit: String(limit) });
  if (group) qs.set("group", group);
  if (unread) qs.set("unread", "1");
  if (cursor) qs.set("cursor", cursor);
  return `/admin/notifications?${qs}`;
}

/** Start of the date filter: midnight (local) N-1 days before `now`; undefined = any date. */
export function since(days: number | undefined, now: Date): number | undefined {
  if (!days) return undefined;
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - (days - 1));
  return d.getTime();
}

/**
 * The centre's rows from its loaded pages (newest first), cut at the date filter, and whether "Load more" can bring more.
 * The API has no date filter: pages are read newest first and the list stops at the first row older than the cutoff.
 */
export function centreRows(pages: readonly NotificationPage[], from: number | undefined): { rows: NotificationView[]; more: boolean } {
  const all = pages.flatMap((p) => p.items);
  const rows = from === undefined ? all : all.filter((n) => Date.parse(n.createdAt) >= from);
  const cut = rows.length < all.length;
  return { rows, more: !cut && !!pages.at(-1)?.nextCursor };
}
