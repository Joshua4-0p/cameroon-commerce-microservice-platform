"use client";

import type { NotificationPage, NotificationView } from "@repo/contracts";
import type { InfiniteData } from "@tanstack/react-query";
import { ADMIN_NAMESPACE, NOTIFICATION_EVENT } from "@repo/contracts/constants";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useRef } from "react";
import { DropdownMenu } from "radix-ui";
import { toast } from "@/components/admin/toast";
import { api } from "@/lib/api";
import { ORDERS_KEY, TODO_KEY } from "@/lib/admin-orders";
import { BELL, BELL_SIZE, type Bell as BellData, CENTRE, COUNTS, NOTIFICATIONS, badgeCount, bellPush, bellRead, notificationsPath, toasts } from "@/lib/notifications";
import { formatDateTime } from "@/lib/orders";
import { cn } from "@/lib/utils";

/**
 * POST /admin/notifications/read; the bell and the centre follow, then are read again (a notification pushed while the
 * request ran is counted once). A failure says so in a toast. Shared with the centre page.
 */
export function useMarkRead() {
  const qc = useQueryClient();
  const te = useTranslations("errors");
  return useMutation({
    mutationFn: async (ids: string[] | "all") => {
      const send = (body: { all: true } | { ids: string[] }) => api<{ unread: number }>("/admin/notifications/read", { method: "POST", body });
      if (ids === "all") return send({ all: true });
      let r = { unread: 0 };
      for (let i = 0; i < ids.length; i += 100) r = await send({ ids: ids.slice(i, i + 100) }); // the API takes 100 at a time
      return r;
    },
    onSuccess: ({ unread }, ids) => {
      const at = new Date().toISOString();
      qc.setQueryData<BellData>(BELL, (b) => bellRead(b, ids, unread, at));
      // the centre's rows turn read now too (W8: their dots stayed until the refetch answered)
      qc.setQueriesData<InfiniteData<NotificationPage>>({ queryKey: CENTRE }, (d) => d && { ...d, pages: d.pages.map((p) => ({ ...p, ...bellRead(p, ids, unread, at)! })) });
      void qc.invalidateQueries({ queryKey: NOTIFICATIONS });
    },
    onError: () => toast(te("generic")),
  });
}

/**
 * Top-bar bell (§11.6, S6, F13): unread badge, a dropdown with the latest notifications (each links to its order, the
 * inventory row or the imports page) and "Mark all as read". Listens on /admin: every new notification lands in the
 * dropdown and the centre at once, and new orders and payments also show a toast (the admin's polite live region). The
 * socket refetches the lot on every (re)connect: pushes sent while it was down are only in the REST list.
 */
export function NotificationBell() {
  const t = useTranslations("notifications");
  const locale = useLocale();
  const router = useRouter();
  const qc = useQueryClient();
  const bell = useQuery({ queryKey: BELL, queryFn: () => api<NotificationPage>(notificationsPath({}, BELL_SIZE)) });
  const read = useMarkRead();

  useEffect(() => {
    let stop = false;
    let off: (() => void) | undefined;
    void import("@/lib/realtime").then(({ listen }) => {
      if (stop) return;
      off = listen(ADMIN_NAMESPACE, {
        on: {
          [NOTIFICATION_EVENT]: (n: NotificationView) => {
            // a bell request already under way may have been answered before this one was stored: ask again
            if (qc.isFetching({ queryKey: BELL })) void qc.invalidateQueries({ queryKey: BELL });
            else qc.setQueryData<BellData>(BELL, (b) => bellPush(b, n));
            void qc.invalidateQueries({ queryKey: CENTRE });
            void qc.invalidateQueries({ queryKey: COUNTS });
            // new orders and payments change the sidebar's "to ship" badge and the orders list
            if (toasts(n)) {
              toast(n.title);
              void qc.invalidateQueries({ queryKey: TODO_KEY });
              void qc.invalidateQueries({ queryKey: ORDERS_KEY });
            }
          },
        },
        onConnected: (c) => c && void qc.invalidateQueries({ queryKey: NOTIFICATIONS }),
      });
    });
    return () => {
      stop = true;
      off?.();
    };
  }, [qc]);

  const unread = bell.data?.unread ?? 0;
  const items = bell.data?.items ?? [];
  // W10: after choosing a link the page changes; focus must not go back to the bell (it kept its focus ring there)
  const navigated = useRef(false);
  const open = (n: NotificationView) => {
    if (!n.readAt) read.mutate([n.id]);
    if (n.data.link) {
      navigated.current = true;
      router.push(n.data.link);
    }
  };
  const item = "flex cursor-default gap-3 rounded-md px-2 py-2 outline-none data-highlighted:bg-muted";

  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger
        aria-label={unread ? t("bellUnread", { count: unread }) : t("bell")}
        className="relative inline-flex size-10 shrink-0 items-center justify-center rounded-full outline-none hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring [&_svg]:size-5"
      >
        <Bell strokeWidth={1.5} aria-hidden />
        {unread > 0 && (
          <span aria-hidden className="absolute top-1 right-0.5 min-w-5 rounded-full bg-brand-500 px-1 text-center text-xs leading-5 font-medium text-black tabular-nums">
            {badgeCount(unread)}
          </span>
        )}
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={6}
          onCloseAutoFocus={(e) => {
            if (navigated.current) e.preventDefault();
            navigated.current = false;
          }}
          className="z-50 flex max-h-[70dvh] w-[min(24rem,calc(100vw-1rem))] flex-col rounded-lg border border-border bg-background text-sm shadow-lg">
          <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2">
            <DropdownMenu.Label className="font-medium">{t("title")}</DropdownMenu.Label>
            {unread > 0 && (
              <DropdownMenu.Item
                className="cursor-default rounded-md px-2 py-1 underline underline-offset-4 outline-none data-highlighted:bg-muted"
                disabled={read.isPending}
                onSelect={(e) => {
                  e.preventDefault(); // stay open: the items turn read
                  read.mutate("all");
                }}
              >
                {t("markAllRead")}
              </DropdownMenu.Item>
            )}
          </div>
          <div className="overflow-y-auto p-1">
            {bell.isPending ? (
              <p className="px-2 py-6 text-center text-muted-foreground">{t("loading")}</p>
            ) : bell.isError ? (
              <p className="px-2 py-6 text-center text-danger">{t("loadError")}</p>
            ) : items.length === 0 ? (
              <p className="px-2 py-6 text-center text-muted-foreground">{t("empty")}</p>
            ) : (
              items.map((n) => (
                <DropdownMenu.Item key={n.id} className={item} onSelect={() => open(n)}>
                  <span aria-hidden className={cn("mt-1.5 size-2 shrink-0 rounded-full", !n.readAt && "bg-brand-500")} />
                  <span className="flex min-w-0 flex-col">
                    <span className={cn("truncate", !n.readAt && "font-medium")}>
                      {n.title}
                      {!n.readAt && <span className="sr-only"> ({t("unread")})</span>}
                    </span>
                    {n.body && <span className="line-clamp-2 text-muted-foreground">{n.body}</span>}
                    <span className="text-xs text-muted-foreground">{formatDateTime(n.createdAt, locale)}</span>
                  </span>
                </DropdownMenu.Item>
              ))
            )}
          </div>
          <DropdownMenu.Item asChild className="block border-t border-border px-3 py-2.5 text-center font-medium underline-offset-4 outline-none hover:underline data-highlighted:bg-muted">
            <Link href="/admin/notifications" onClick={() => (navigated.current = true)}>
              {t("seeAll")}
            </Link>
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
