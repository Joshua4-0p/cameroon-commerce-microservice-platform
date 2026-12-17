import type { NotificationPage, NotificationView } from "@repo/contracts";
import { describe, expect, it } from "vitest";
import { BELL_SIZE, badgeCount, CENTRE, COUNTS, NOTIFICATIONS, bellPush, bellRead, centreRows, groupOf, notificationsPath, since, toasts } from "./notifications";

const n = (id: string, over: Partial<NotificationView> = {}): NotificationView => ({
  id,
  type: "ORDER_CREATED",
  title: `t${id}`,
  body: "",
  data: {},
  createdAt: "2026-12-16T12:00:00.000Z",
  ...over,
});

describe("bell state (unread count)", () => {
  it("a push goes on top and counts as unread once; a repeat or an already read one does not count", () => {
    const b = { unread: 1, items: [n("1")] };
    const b2 = bellPush(b, n("2"))!;
    expect(b2.unread).toBe(2);
    expect(b2.items.map((i) => i.id)).toEqual(["2", "1"]);
    expect(bellPush(b2, n("2"))).toBe(b2); // the same push twice (two gateway pushes, a reconnect race)
    expect(bellPush(b2, n("3", { readAt: "2026-12-16T12:01:00.000Z" }))!.unread).toBe(2);
    expect(bellPush(undefined, n("4"))).toBeUndefined(); // not loaded yet: the first fetch brings it
  });

  it("keeps only the latest BELL_SIZE in the dropdown", () => {
    let b = { unread: 0, items: [] as NotificationView[] };
    for (let i = 0; i < BELL_SIZE + 3; i++) b = bellPush(b, n(String(i)))!;
    expect(b.items).toHaveLength(BELL_SIZE);
    expect(b.items[0].id).toBe(String(BELL_SIZE + 2));
    expect(b.unread).toBe(BELL_SIZE + 3); // the count is not capped by the list
  });

  it("mark read: those items (or all) turn read, the count is the server's", () => {
    const at = "2026-12-16T13:00:00.000Z";
    const b = { unread: 5, items: [n("1"), n("2"), n("3", { readAt: "2026-12-16T12:30:00.000Z" })] };
    const one = bellRead(b, ["1"], 4, at)!;
    expect(one.unread).toBe(4);
    expect(one.items.map((i) => i.readAt)).toEqual([at, undefined, "2026-12-16T12:30:00.000Z"]);
    const all = bellRead(b, "all", 0, at)!;
    expect(all.unread).toBe(0);
    expect(all.items.every((i) => i.readAt)).toBe(true);
    expect(all.items[2].readAt).toBe("2026-12-16T12:30:00.000Z"); // already read: unchanged
  });

  it("badge shows 99+ past 99", () => {
    expect([1, 99, 100, 2500].map(badgeCount)).toEqual(["1", "99", "99+", "99+"]);
  });
});

it("toast routing: new orders and payments toast; stock and imports only light up the bell", () => {
  expect(["ORDER_CREATED", "PAYMENT_SUCCEEDED", "PAYMENT_FAILED", "REFUND_NEEDED"].every((type) => toasts({ type: type as never }))).toBe(true);
  expect(["LOW_STOCK", "OUT_OF_STOCK", "BULK_IMPORT_DONE"].some((type) => toasts({ type: type as never }))).toBe(false);
  expect(groupOf("OUT_OF_STOCK")).toBe("stock");
  expect(groupOf("NEW_KIND")).toBeUndefined();
});

describe("notification centre", () => {
  it("query: group, unread only, cursor", () => {
    expect(notificationsPath({}, 10)).toBe("/admin/notifications?limit=10");
    expect(notificationsPath({ group: "payments", unread: true }, 50, "0193-x")).toBe("/admin/notifications?limit=50&group=payments&unread=1&cursor=0193-x");
    expect(notificationsPath({ unread: false }, 50)).toBe("/admin/notifications?limit=50");
  });

  it("date filter: from local midnight N-1 days back", () => {
    const now = new Date(2026, 11, 16, 15, 30);
    expect(since(undefined, now)).toBeUndefined();
    expect(since(1, now)).toBe(new Date(2026, 11, 16).getTime());
    expect(since(7, now)).toBe(new Date(2026, 11, 10).getTime());
  });

  it("rows stop at the date cutoff; Load more only while the last page has a cursor and nothing was cut", () => {
    const page = (ids: [string, string][], nextCursor?: string): NotificationPage => ({ items: ids.map(([id, createdAt]) => n(id, { createdAt })), nextCursor, unread: 0 });
    const p1 = page([["3", "2026-12-16T10:00:00.000Z"], ["2", "2026-12-15T10:00:00.000Z"]], "2");
    const p2 = page([["1", "2026-12-01T10:00:00.000Z"]]);
    expect(centreRows([p1], undefined)).toMatchObject({ more: true });
    expect(centreRows([p1, p2], undefined)).toMatchObject({ more: false });
    expect(centreRows([p1], Date.parse("2026-12-15T00:00:00.000Z")).more).toBe(true); // all in range so far
    const cut = centreRows([p1], Date.parse("2026-12-16T00:00:00.000Z"));
    expect(cut.rows.map((r) => r.id)).toEqual(["3"]);
    expect(cut.more).toBe(false); // older rows only from here: nothing more to load
    expect(centreRows([], undefined)).toEqual({ rows: [], more: false });
  });
});

describe("query keys", () => {
  it("the centre's counts are not under CENTRE (mark-read patches every CENTRE entry as a list of pages)", () => {
    expect(COUNTS.slice(0, CENTRE.length)).not.toEqual([...CENTRE]);
    expect(COUNTS.slice(0, NOTIFICATIONS.length)).toEqual([...NOTIFICATIONS]); // refetched with the rest on reconnect
  });
});
