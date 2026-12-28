"use client";

import type { EmailPreferences, NotificationCounts, NotificationPage, NotificationView } from "@repo/contracts";
import { EMAIL_TOPICS_BY_ROLE, NOTIFICATION_GROUPS, type EmailTopic, type NotificationGroup, type StaffRole } from "@repo/contracts/constants";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, CreditCard, FileUp, Package, ShoppingCart } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { useState } from "react";
import { FilterChip, SelectionBar, ViewTabs } from "@/components/admin/index-table";
import { EmailForm } from "@/components/admin/email-form";
import { useMarkRead } from "@/components/admin/notification-bell";
import { EmptyState, PageHeader } from "@/components/admin/page-header";
import { toast } from "@/components/admin/toast";
import { Button } from "@/components/ui/button";
import { LoadError } from "@/components/load-error";
import { api } from "@/lib/api";
import { CENTRE, CENTRE_PAGE_SIZE, COUNTS, type CentreFilters, centreRows, groupOf, notificationsPath, since } from "@/lib/notifications";
import { formatDateTime } from "@/lib/orders";
import { cn } from "@/lib/utils";

type Tab = "all" | NotificationGroup;
const TABS: Tab[] = ["all", ...(Object.keys(NOTIFICATION_GROUPS) as NotificationGroup[])];
const DAYS = [1, 7, 30];
const ICON: Record<NotificationGroup, typeof Bell> = { orders: ShoppingCart, payments: CreditCard, stock: Package, imports: FileUp };

/**
 * Notification centre (§11.6 index shape, S6, F13): tabs per kind, filter chips (unread, date), rows newest first with
 * checkboxes and "Mark as read", 50 rows then "Load more" (cursor). A row opens what it is about and marks it read. New
 * notifications appear as they arrive (the bell's socket refetches this list).
 */
export function NotificationCentre() {
  const t = useTranslations("notifications");
  const router = useRouter();
  const [tab, setTab] = useState<Tab>("all");
  const [unread, setUnread] = useState(false);
  const [days, setDays] = useState<number>();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const filters: CentreFilters = { group: tab === "all" ? undefined : tab, unread };
  const list = useInfiniteQuery({
    queryKey: [...CENTRE, filters],
    queryFn: ({ pageParam }) => api<NotificationPage>(notificationsPath(filters, CENTRE_PAGE_SIZE, pageParam)),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (p) => p.nextCursor,
  });
  const read = useMarkRead();
  // Tab badges: unread per kind while "only unread" is on, else every notification of the kind.
  const counts = useQuery({ queryKey: COUNTS, queryFn: () => api<NotificationCounts>("/admin/notifications/counts") });
  const countOf = (v: Tab) => {
    const c = counts.data && (v === "all" ? counts.data.all : counts.data.groups[v]);
    return c && (unread ? c.unread : c.total);
  };
  const { rows, more } = centreRows(list.data?.pages ?? [], since(days, new Date()));
  const total = list.data?.pages[0]?.unread ?? 0;
  const chosen = rows.filter((n) => selected.has(n.id) && !n.readAt).map((n) => n.id);
  const allSelected = rows.length > 0 && rows.every((n) => selected.has(n.id));
  const filtered = tab !== "all" || unread || !!days;
  const reset = () => setSelected(new Set());

  const markRead = (ids: string[] | "all") =>
    read.mutate(ids, {
      onSuccess: () => {
        reset();
        toast(t("markedRead"));
      },
    });
  const open = (n: NotificationView) => {
    if (!n.readAt) read.mutate([n.id]);
    if (n.data.link) router.push(n.data.link);
  };

  return (
    <>
      <PageHeader
        title={t("title")}
        description={t("description")}
        action={
          <div className="flex flex-wrap items-center gap-4">
            <Link href="/admin/notifications/settings" className="underline underline-offset-4 hover:text-brand-700">
              {t("emailSettings")}
            </Link>
            <Button disabled={!total || read.isPending} onClick={() => markRead("all")}>
              {t("markAllRead")}
            </Button>
          </div>
        }
      />
      <div className="overflow-hidden rounded-lg border border-border bg-background">
        <ViewTabs
          label={t("kinds")}
          value={tab}
          onChange={(v) => {
            setTab(v);
            reset();
          }}
          tabs={TABS.map((v) => ({ value: v, label: t(`tab.${v}`), count: countOf(v) }))}
        />
        <div className="flex flex-wrap gap-2 border-b border-border p-3">
          <FilterChip
            label={t("status")}
            value={unread ? "unread" : ""}
            onChange={(v) => {
              setUnread(v === "unread");
              reset();
            }}
            allLabel={t("anyStatus")}
            options={[{ value: "unread", label: t("onlyUnread") }]}
          />
          <FilterChip
            label={t("date")}
            value={days ? String(days) : ""}
            onChange={(v) => {
              setDays(v ? Number(v) : undefined);
              reset();
            }}
            allLabel={t("anyDate")}
            options={DAYS.map((d) => ({ value: String(d), label: t("lastDays", { days: d }) }))}
          />
        </div>

        {list.isPending ? (
          <p role="status" className="p-6 text-muted-foreground">
            {t("loading")}
          </p>
        ) : list.isError ? (
          <LoadError error={list.error} onRetry={list.refetch} />
        ) : rows.length === 0 ? (
          filtered ? (
            <EmptyState
              icon={Bell}
              text={t("noMatch")}
              action={
                <Button
                  variant="secondary"
                  onClick={() => {
                    setTab("all");
                    setUnread(false);
                    setDays(undefined);
                  }}
                >
                  {t("showAll")}
                </Button>
              }
            />
          ) : (
            <EmptyState icon={Bell} text={t("emptyCentre")} />
          )
        ) : (
          <>
            {selected.size > 0 && (
              <SelectionBar count={selected.size} onClear={reset}>
                <Button variant="outline" size="sm" disabled={!chosen.length || read.isPending} onClick={() => markRead(chosen)}>
                  {t("markRead")}
                </Button>
              </SelectionBar>
            )}
            <table className="w-full text-left text-sm">
              <thead className="border-b border-border bg-muted text-muted-foreground">
                <tr>
                  <th className="h-10 w-10 px-4">
                    <input
                      type="checkbox"
                      aria-label={t("selectAll")}
                      checked={allSelected}
                      onChange={() => setSelected(allSelected ? new Set() : new Set(rows.map((n) => n.id)))}
                      className="size-4 accent-black"
                    />
                  </th>
                  <th className="h-10 px-2 font-medium">{t("notification")}</th>
                  <th className="hidden h-10 px-4 font-medium md:table-cell">{t("received")}</th>
                </tr>
              </thead>
              <tbody className={list.isFetching && !list.isFetchingNextPage ? "opacity-60" : undefined}>
                {rows.map((n) => (
                  <Row
                    key={n.id}
                    n={n}
                    selected={selected.has(n.id)}
                    onToggle={() =>
                      setSelected((s) => {
                        const next = new Set(s);
                        if (!next.delete(n.id)) next.add(n.id);
                        return next;
                      })
                    }
                    onOpen={() => open(n)}
                  />
                ))}
              </tbody>
            </table>
            {more && (
              <div className="flex justify-center border-t border-border p-3">
                <Button variant="secondary" size="sm" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
                  {list.isFetchingNextPage ? t("loading") : t("loadMore")}
                </Button>
              </div>
            )}
          </>
        )}
      </div>
    </>
  );
}

function Row({ n, selected, onToggle, onOpen }: { n: NotificationView; selected: boolean; onToggle: () => void; onOpen: () => void }) {
  const t = useTranslations("notifications");
  const locale = useLocale();
  const group = groupOf(n.type);
  const Icon = group ? ICON[group] : Bell;
  const when = formatDateTime(n.createdAt, locale);
  return (
    <tr
      onClick={(e) => !(e.target as HTMLElement).closest("input,a,button") && onOpen()}
      className="h-12 cursor-pointer border-b border-border last:border-0 hover:bg-muted/60"
    >
      <td className="px-4">
        <input type="checkbox" aria-label={t("select", { title: n.title })} checked={selected} onChange={onToggle} className="size-4 accent-black" />
      </td>
      <td className="px-2 py-2">
        <div className="flex items-start gap-3">
          <Icon className="mt-0.5 size-5 shrink-0 text-muted-foreground" strokeWidth={1.5} aria-hidden />
          <div className="min-w-0">
            <p className="flex flex-wrap items-center gap-2">
              {n.data.link ? (
                <Link
                  href={n.data.link}
                  onClick={(e) => {
                    e.preventDefault();
                    onOpen();
                  }}
                  className={cn("hover:underline", !n.readAt && "font-medium")}
                >
                  {n.title}
                </Link>
              ) : (
                <span className={cn(!n.readAt && "font-medium")}>{n.title}</span>
              )}
              {!n.readAt && (
                <span className="size-2 rounded-full bg-brand-500">
                  <span className="sr-only">{t("unread")}</span>
                </span>
              )}
            </p>
            {n.body && <p className="text-muted-foreground">{n.body}</p>}
            <p className="text-xs text-muted-foreground md:hidden">{when}</p>
          </div>
        </div>
      </td>
      <td className="hidden px-4 whitespace-nowrap text-muted-foreground md:table-cell">{when}</td>
    </tr>
  );
}

const TOPIC_KEYS = { orders: "emailOrders", payments: "emailPayments", stock: "emailStock" } as const;

/**
 * Email preferences (§11.6 settings shape, F17 admin channel): the topics the staff member's role receives, each saved
 * as soon as it is switched. Emails go to the account's address; without one, none are sent.
 */
export function EmailSettings({ role, email: saved }: { role: StaffRole; email?: string }) {
  const t = useTranslations("notifications");
  const [email, setEmail] = useState(saved);
  const te = useTranslations("errors");
  const qc = useQueryClient();
  const key = ["notification-preferences"];
  const prefs = useQuery({ queryKey: key, queryFn: () => api<EmailPreferences>("/admin/notification-preferences") });
  const save = useMutation({
    mutationFn: (p: EmailPreferences) => api<EmailPreferences>("/admin/notification-preferences", { method: "PUT", body: p }),
    onSuccess: (p) => {
      qc.setQueryData(key, p);
      toast(t("saved"));
    },
  });
  const topics = EMAIL_TOPICS_BY_ROLE[role];
  const value = save.isPending ? save.variables : prefs.data;

  return (
    <>
      <PageHeader title={t("settingsTitle")} />
      <div className="grid gap-6 md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
        <div>
          <h2 className="text-base font-medium">{t("emailTitle")}</h2>
          <p className="mt-1 text-muted-foreground">{t("emailHelp")}</p>
        </div>
        <div className="flex flex-col gap-4 rounded-xl border border-border bg-background p-5">
          <p className={cn(!email && "text-warning")}>{email ? t("emailTo", { email }) : t("noEmail")}</p>
          {/* W9: each staff member sets their own address here (an admin can also set it on the Staff page) */}
          <EmailForm
            path="/admin/profile"
            initial={email}
            onSaved={(u) => {
              setEmail(u.email);
              toast(t("emailSaved"));
            }}
          />
          {prefs.isPending ? (
            <p role="status" className="text-muted-foreground">
              {t("loading")}
            </p>
          ) : prefs.isError || !value ? (
            <p role="alert" className="text-danger">
              {t("loadError")}
            </p>
          ) : (
            <fieldset className="flex flex-col divide-y divide-border">
              <legend className="sr-only">{t("emailTitle")}</legend>
              {topics.map((topic: EmailTopic) => (
                <label key={topic} className="flex cursor-pointer items-start justify-between gap-4 py-3">
                  <span>
                    <span className="block font-medium">{t(TOPIC_KEYS[topic])}</span>
                    <span className="block text-muted-foreground">{t(`${TOPIC_KEYS[topic]}Help`)}</span>
                  </span>
                  <input
                    type="checkbox"
                    role="switch"
                    checked={value[topic]}
                    disabled={save.isPending}
                    onChange={(e) => save.mutate({ ...value, [topic]: e.target.checked })}
                    className="mt-1 size-5 shrink-0 accent-black"
                  />
                </label>
              ))}
            </fieldset>
          )}
          {save.isError && (
            <p role="alert" className="text-danger">
              {te("generic")}
            </p>
          )}
        </div>
      </div>
    </>
  );
}
