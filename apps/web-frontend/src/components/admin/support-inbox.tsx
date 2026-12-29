"use client";

import type { ChatConversationDetail, ChatConversationPage, ChatConversationView, ChatMessageView, ChatReadEvent } from "@repo/contracts";
import { CHAT_NAMESPACE, CHAT_SERVER_EVENTS } from "@repo/contracts/constants";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { MessageSquare, ShoppingCart } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { lazy, Suspense, useEffect, useRef } from "react";
import { EmptyState, PageHeader } from "@/components/admin/page-header";
import { ViewTabs } from "@/components/admin/index-table";
import { useUser } from "@/components/session-provider";
import { BookCover } from "@/components/shop/book-cover";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { CHAT_KEYS, INBOX_VIEWS, type InboxView, listConversation, listMessage, listRead, patchLists } from "@/lib/chat";
import { storeToday } from "@/lib/admin-orders";
import { formatDateTime, formatTime } from "@/lib/orders";
import { cn } from "@/lib/utils";

import type { Agent, Me } from "@/components/admin/support-conversation";

const focus = "outline-none focus-visible:ring-[3px] focus-visible:ring-ring";
// The open conversation (log, composer, assign / close, context sidebar): fetched once one is selected (U1).
const Conversation = lazy(() => import("@/components/admin/support-conversation"));

/**
 * Admin > Messages (§11.6, plan Phase 8): conversation list (unassigned / mine / all, unread badges, book or order
 * thumbnail), the conversation, and a context sidebar (the book or order, the customer's recent orders). Live over
 * /chat; the selected conversation is in the URL (?c=). Role rules mirror the server's: an agent acts only in an
 * unassigned or their own conversation, an admin in any open one; a refusal still comes back as a toast.
 */
export function SupportInbox() {
  const t = useTranslations("chat");
  const user = useUser()!;
  const me: Me = { id: user.id, role: user.role };
  const qc = useQueryClient();
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const view: InboxView = (INBOX_VIEWS as readonly string[]).includes(sp.get("view") ?? "") ? (sp.get("view") as InboxView) : "unassigned";
  const selected = sp.get("c") ?? undefined;
  const go = (next: { view?: InboxView; c?: string | null }) => {
    const q = new URLSearchParams(sp);
    if (next.view) q.set("view", next.view);
    if (next.c === null) q.delete("c");
    else if (next.c) q.set("c", next.c);
    router.replace(`${pathname}?${q}`, { scroll: false });
  };

  const list = useQuery({
    queryKey: CHAT_KEYS.list(view),
    queryFn: () => api<ChatConversationPage>(`/admin/conversations?view=${view}&pageSize=50`),
    staleTime: 0,
  });
  const agents = useQuery({ queryKey: CHAT_KEYS.agents, queryFn: () => api<Agent[]>("/admin/chat/agents"), staleTime: 5 * 60_000 });
  const nameOf = (id?: string) => (id === me.id ? t("you") : agents.data?.find((a) => a.id === id)?.fullName);

  // Live: patch the lists in place; a new conversation or a change of status / assignee re-reads them (views change).
  const open = useRef(selected);
  useEffect(() => {
    // Back to the list (below lg the list and the conversation take turns): focus the row just left, not the page.
    if (open.current && !selected) document.getElementById(`chat-row-${open.current}`)?.focus();
    open.current = selected;
  }, [selected]);
  useEffect(() => {
    let stop = false;
    let off: (() => void) | undefined;
    const ev = CHAT_SERVER_EVENTS;
    const refetch = () => {
      void qc.invalidateQueries({ queryKey: CHAT_KEYS.lists });
      void qc.invalidateQueries({ queryKey: CHAT_KEYS.unassigned });
    };
    void import("@/lib/realtime").then(({ listen }) => {
      if (stop) return;
      off = listen(CHAT_NAMESPACE, {
        on: {
          [ev.ready]: () => void qc.invalidateQueries({ queryKey: CHAT_KEYS.all }),
          [ev.conversation]: (c: ChatConversationView) => {
            let changed = false;
            patchLists(qc, (items) => {
              const r = listConversation(items, c);
              changed ||= r.refetch;
              return r.items;
            });
            // a detail read already under way may have been answered before this change: ask again rather than patch
            if (qc.isFetching({ queryKey: CHAT_KEYS.detail(c.id) })) void qc.invalidateQueries({ queryKey: CHAT_KEYS.detail(c.id) });
            else
              qc.setQueryData<ChatConversationDetail>(CHAT_KEYS.detail(c.id), (d) =>
                d && { ...d, conversation: { ...d.conversation, status: c.status, assignedAgentId: c.assignedAgentId, lastSeq: c.lastSeq, lastMessageAt: c.lastMessageAt } },
              );
            if (changed) refetch();
          },
          [ev.message]: (m: ChatMessageView) => patchLists(qc, (items) => listMessage(items, m, me.id, open.current)),
          [ev.read]: (e: ChatReadEvent) => patchLists(qc, (items) => listRead(items, e, me)),
        },
      });
    });
    return () => {
      stop = true;
      off?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- me is the signed-in user, stable for the page's life
  }, [qc]);

  const items = list.data?.items ?? [];
  return (
    <>
      <PageHeader title={t("inboxTitle")} description={t("inboxDescription")} />
      <div
        className={cn(
          "grid h-[calc(100dvh-12rem)] min-h-[480px] overflow-hidden rounded-xl border border-border bg-background lg:grid-cols-[320px_minmax(0,1fr)] xl:grid-cols-[320px_minmax(0,1fr)_280px]",
        )}
      >
        <section aria-label={t("conversations")} className={cn("flex min-h-0 flex-col border-border lg:border-r", selected && "max-lg:hidden")}>
          <ViewTabs label={t("views")} value={view} onChange={(v) => go({ view: v })} tabs={INBOX_VIEWS.map((v) => ({ value: v, label: t(`view.${v}`) }))} />
          <div className="min-h-0 flex-1 overflow-y-auto">
            {list.isPending ? (
              <p className="p-6 text-center text-muted-foreground">{t("loading")}</p>
            ) : list.isError ? (
              <div role="alert" className="flex flex-col items-center gap-2 p-6 text-center">
                <p className="text-danger">{t("loadError")}</p>
                <Button variant="outline" size="sm" onClick={() => void list.refetch()}>
                  {t("retry")}
                </Button>
              </div>
            ) : items.length === 0 ? (
              <EmptyState icon={MessageSquare} text={t(`empty.${view}`)} />
            ) : (
              <ul>
                {items.map((c) => (
                  <li key={c.id}>
                    <Row c={c} active={c.id === selected} assignee={c.assignedAgentId ? nameOf(c.assignedAgentId) : undefined} onOpen={() => go({ c: c.id })} />
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
        {selected ? (
          <Suspense fallback={<p className="flex items-center justify-center p-8 text-muted-foreground xl:col-span-2">{t("loading")}</p>}>
            <Conversation key={selected} id={selected} me={me} agents={agents.data ?? []} nameOf={nameOf} onBack={() => go({ c: null })} />
          </Suspense>
        ) : (
          <div className="hidden items-center justify-center p-8 text-center text-muted-foreground lg:flex xl:col-span-2">{t("pick")}</div>
        )}
      </div>
    </>
  );
}

function Row({ c, active, assignee, onOpen }: { c: ChatConversationView; active: boolean; assignee?: string; onOpen: () => void }) {
  const t = useTranslations("chat");
  const locale = useLocale();
  const ctx = c.context;
  const subject = ctx?.kind === "product" ? ctx.title : ctx?.kind === "order" ? t("orderSubject", { number: ctx.number }) : t("generalSubject");
  const today = storeToday(Date.parse(c.lastMessageAt)) === storeToday(); // a store (Douala) day, like the times shown
  return (
    <button
      id={`chat-row-${c.id}`}
      type="button"
      onClick={onOpen}
      aria-current={active || undefined}
      className={cn("flex w-full gap-3 border-b border-border px-3 py-3 text-left hover:bg-muted/60", focus, "focus-visible:ring-inset", active && "bg-muted")}
    >
      {ctx?.imageUrl ? (
        <BookCover src={ctx.imageUrl} alt="" sizes="40px" className="w-10 shrink-0" />
      ) : (
        <span className="flex size-10 shrink-0 items-center justify-center rounded-md bg-muted [&_svg]:size-5">
          {ctx?.kind === "order" ? <ShoppingCart aria-hidden strokeWidth={1.5} /> : <MessageSquare aria-hidden strokeWidth={1.5} />}
        </span>
      )}
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex items-center gap-2">
          <span className={cn("truncate", c.unread > 0 && "font-semibold")}>{c.customerName || t("customer")}</span>
          {c.customerOnline && (
            <span className="size-2 shrink-0 rounded-full bg-success">
              <span className="sr-only">{t("online")}</span>
            </span>
          )}
          <span className="ml-auto shrink-0 text-xs text-muted-foreground">{today ? formatTime(c.lastMessageAt, locale) : formatDateTime(c.lastMessageAt, locale)}</span>
        </span>
        <span className="truncate text-xs text-muted-foreground">{subject}</span>
        <span className="flex items-center gap-2">
          {/* plain text, never HTML */}
          <span className="min-w-0 flex-1 truncate text-muted-foreground">{c.lastMessage?.body ?? ""}</span>
          {c.unread > 0 && (
            <span className="min-w-5 shrink-0 rounded-full bg-brand-500 px-1.5 text-center text-xs leading-5 font-medium text-black tabular-nums">
              <span aria-hidden>{c.unread > 99 ? "99+" : c.unread}</span>
              <span className="sr-only">{t("unread", { count: c.unread })}</span>
            </span>
          )}
        </span>
        <span className="text-xs text-muted-foreground">
          {c.status === "CLOSED" ? t("closed") : assignee ? t("assignedTo", { name: assignee }) : t("unassigned")}
        </span>
      </span>
    </button>
  );
}
