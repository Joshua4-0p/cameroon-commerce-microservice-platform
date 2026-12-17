"use client";

import type { ChatConversationDetail, ChatConversationPage, ChatConversationView, ChatMessageView, ChatReadEvent, Role } from "@repo/contracts";
import { CHAT_NAMESPACE, CHAT_SERVER_EVENTS, type OrderStatus } from "@repo/contracts/constants";
import { type QueryClient, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ChevronDown, MessageSquare, ShoppingCart } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { DropdownMenu } from "radix-ui";
import { OrderStatusBadge } from "@/components/account/orders";
import { ConfirmDialog } from "@/components/admin/details";
import { EmptyState, PageHeader } from "@/components/admin/page-header";
import { ViewTabs } from "@/components/admin/index-table";
import { toast } from "@/components/admin/toast";
import { ChatPane } from "@/components/chat/chat-pane";
import { useChat } from "@/components/chat/use-chat";
import { useUser } from "@/components/session-provider";
import { BookCover } from "@/components/shop/book-cover";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ApiRequestError, api } from "@/lib/api";
import { CHAT_KEYS, INBOX_VIEWS, type InboxView, listConversation, listMessage, listRead, listUnread, staffCanAct } from "@/lib/chat";
import { formatXaf } from "@/lib/format";
import { formatDateTime, formatTime } from "@/lib/orders";
import { cn } from "@/lib/utils";

type Agent = { id: string; fullName: string; role: Role };
type Me = { id: string; role: Role };
const focus = "outline-none focus-visible:ring-[3px] focus-visible:ring-ring";

const patchLists = (qc: QueryClient, f: (items: ChatConversationView[]) => ChatConversationView[]) =>
  qc.setQueriesData<ChatConversationPage>({ queryKey: CHAT_KEYS.lists }, (p) => p && { ...p, items: f(p.items) });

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
          <Conversation key={selected} id={selected} me={me} agents={agents.data ?? []} nameOf={nameOf} onBack={() => go({ c: null })} />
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
  const today = new Date(c.lastMessageAt).toDateString() === new Date().toDateString();
  return (
    <button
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

function Conversation({ id, me, agents, nameOf, onBack }: { id: string; me: Me; agents: Agent[]; nameOf: (id?: string) => string | undefined; onBack: () => void }) {
  const t = useTranslations("chat");
  const te = useTranslations("errors");
  const qc = useQueryClient();
  const detail = useQuery({ queryKey: CHAT_KEYS.detail(id), queryFn: () => api<ChatConversationDetail>(`/admin/conversations/${encodeURIComponent(id)}`), staleTime: 0 });
  const c = detail.data?.conversation;
  const [closing, setClosing] = useState(false);
  const visible = useVisible();

  const chat = useChat({
    base: "/admin",
    conversationId: id,
    me,
    visible,
    peerReadSeq: c?.peerReadSeq,
    onRead: (cid, unread) => patchLists(qc, (items) => listUnread(items, cid, unread)),
  });

  const done = async (next: ChatConversationView, message: string) => {
    // cancel a read started before the change (it would answer with the old state), then show the answer at once
    await qc.cancelQueries({ queryKey: CHAT_KEYS.detail(id) });
    qc.setQueryData<ChatConversationDetail>(CHAT_KEYS.detail(id), (d) => d && { ...d, conversation: { ...d.conversation, ...next } });
    void qc.invalidateQueries({ queryKey: CHAT_KEYS.lists });
    void qc.invalidateQueries({ queryKey: CHAT_KEYS.unassigned });
    toast(message);
  };
  const failed = (e: unknown) => {
    void qc.invalidateQueries({ queryKey: CHAT_KEYS.detail(id) });
    void qc.invalidateQueries({ queryKey: CHAT_KEYS.lists });
    const status = e instanceof ApiRequestError ? e.status : 0;
    toast(status === 403 ? t("colleagues") : status === 409 ? t("changed") : te("generic"));
  };
  const assign = useMutation({
    mutationFn: (agentId: string) => api<ChatConversationView>(`/admin/conversations/${encodeURIComponent(id)}/assign`, { method: "POST", body: { agentId } }),
    onSuccess: (v, agentId) => done(v, agentId === me.id ? t("assignedToYou") : t("assignedToast", { name: nameOf(agentId) ?? "" })),
    onError: failed,
  });
  const close = useMutation({
    mutationFn: () => api<ChatConversationView>(`/admin/conversations/${encodeURIComponent(id)}/close`, { method: "POST" }),
    onSuccess: (v) => {
      setClosing(false);
      return done(v, t("closedToast"));
    },
    onError: (e) => {
      setClosing(false);
      failed(e);
    },
  });

  if (detail.isPending)
    return <p className="flex items-center justify-center p-8 text-muted-foreground xl:col-span-2">{t("loading")}</p>;
  if (detail.isError || !c)
    return (
      <div role="alert" className="flex flex-col items-center justify-center gap-3 p-8 xl:col-span-2">
        <p className="text-danger">{detail.error instanceof ApiRequestError && detail.error.status === 404 ? t("notFound") : t("loadError")}</p>
        <Button variant="outline" size="sm" onClick={onBack}>
          {t("back")}
        </Button>
      </div>
    );

  const can = staffCanAct(c, me);
  const name = c.customerName || t("customer");
  const others = agents.filter((a) => a.id !== c.assignedAgentId);
  const busy = assign.isPending || close.isPending;
  const disabled =
    c.status === "CLOSED" ? t("closedStaff") : can ? undefined : t("colleagueOwns", { name: nameOf(c.assignedAgentId) ?? t("aColleague") });

  return (
    <>
      <section aria-label={t("conversationWith", { name })} className="flex min-h-0 flex-col">
        <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border px-4 py-3">
          <button type="button" onClick={onBack} aria-label={t("back")} className={cn("-ml-2 inline-flex size-9 items-center justify-center rounded-full hover:bg-muted lg:hidden [&_svg]:size-5", focus)}>
            <ArrowLeft strokeWidth={1.5} aria-hidden />
          </button>
          <div className="min-w-0 flex-1">
            <h2 className="flex items-center gap-2 text-base font-medium">
              <span className="truncate">{name}</span>
              {c.status === "CLOSED" ? <Badge tone="neutral">{t("closed")}</Badge> : <Badge tone="success">{t("open")}</Badge>}
            </h2>
            <p className="text-xs text-muted-foreground">
              {c.customerOnline ? t("online") : t("offline")} · {c.assignedAgentId ? t("assignedTo", { name: nameOf(c.assignedAgentId) ?? t("aColleague") }) : t("unassigned")}
            </p>
          </div>
          {can && (
            <div className="flex flex-wrap items-center gap-2">
              {c.assignedAgentId !== me.id && (
                <Button variant="secondary" size="sm" disabled={busy} onClick={() => assign.mutate(me.id)}>
                  {t("assignToMe")}
                </Button>
              )}
              {others.length > 0 && (
                <DropdownMenu.Root>
                  <DropdownMenu.Trigger asChild>
                    <Button variant="outline" size="sm" disabled={busy}>
                      {t("assignTo")}
                      <ChevronDown strokeWidth={1.5} aria-hidden />
                    </Button>
                  </DropdownMenu.Trigger>
                  <DropdownMenu.Portal>
                    <DropdownMenu.Content align="end" sideOffset={6} className="z-50 min-w-56 rounded-lg border border-border bg-background p-1 text-sm shadow-lg">
                      {others.map((a) => (
                        <DropdownMenu.Item
                          key={a.id}
                          onSelect={() => assign.mutate(a.id)}
                          className="flex h-9 cursor-default items-center rounded-md px-2 outline-none data-highlighted:bg-muted"
                        >
                          {a.id === me.id ? t("you") : a.fullName}
                        </DropdownMenu.Item>
                      ))}
                    </DropdownMenu.Content>
                  </DropdownMenu.Portal>
                </DropdownMenu.Root>
              )}
              <Button variant="outline" size="sm" disabled={busy} onClick={() => setClosing(true)}>
                {t("close")}
              </Button>
            </div>
          )}
        </header>
        <ChatPane
          chat={chat}
          label={t("logLabelStaff", { name })}
          typingText={chat.peerTyping === "CUSTOMER" ? t("customerTyping", { name }) : t("colleagueTyping")}
          nameOf={(l) => (l.ours && l.senderId !== me.id ? (nameOf(l.senderId) ?? t("aColleague")) : undefined)}
          disabled={disabled}
          intro={<p className="m-auto text-sm text-muted-foreground">{t("noMessages")}</p>}
        />
      </section>
      <ContextSidebar detail={detail.data} />
      <ConfirmDialog
        open={closing}
        onOpenChange={setClosing}
        title={t("closeTitle", { name })}
        consequence={t("closeConsequence")}
        confirmLabel={t("close")}
        pending={close.isPending}
        onConfirm={() => close.mutate()}
      />
    </>
  );
}

/** The book or order the conversation is about, and the customer's latest orders (§11.6 side column). */
function ContextSidebar({ detail }: { detail: ChatConversationDetail }) {
  const t = useTranslations("chat");
  const locale = useLocale();
  const ctx = detail.conversation.context;
  const card = "flex flex-col gap-3 border-b border-border p-4";
  return (
    <aside aria-label={t("context")} className="hidden min-h-0 overflow-y-auto border-l border-border xl:block">
      {ctx?.kind === "product" && (
        <section className={card}>
          <h3 className="text-xs font-medium tracking-[0.08em] text-muted-foreground uppercase">{t("aboutBook")}</h3>
          <div className="flex gap-3">
            {ctx.imageUrl && <BookCover src={ctx.imageUrl} alt="" sizes="64px" className="w-16 shrink-0" />}
            <div className="flex min-w-0 flex-col gap-1">
              <p className="font-medium">{ctx.title}</p>
              <p className="tabular-nums">{formatXaf(ctx.priceXaf)}</p>
              <Link href={`/admin/products/${ctx.productId}`} className="underline underline-offset-4 hover:text-brand-700">
                {t("openBook")}
              </Link>
              <Link href={`/p/${ctx.slug}`} target="_blank" className="underline underline-offset-4 hover:text-brand-700">
                {t("seeInShop")}
              </Link>
            </div>
          </div>
        </section>
      )}
      {ctx?.kind === "order" && (
        <section className={card}>
          <h3 className="text-xs font-medium tracking-[0.08em] text-muted-foreground uppercase">{t("aboutOrder")}</h3>
          <div className="flex gap-3">
            {ctx.imageUrl && <BookCover src={ctx.imageUrl} alt="" sizes="64px" className="w-16 shrink-0" />}
            <div className="flex min-w-0 flex-col items-start gap-1">
              <Link href={`/admin/orders/${ctx.orderId}`} className="font-medium underline-offset-4 hover:underline">
                {ctx.number}
              </Link>
              <OrderStatusBadge status={ctx.status as OrderStatus} />
              <p className="tabular-nums">{t("orderLine", { total: formatXaf(ctx.totalXaf), count: ctx.itemCount })}</p>
              <p className="text-xs text-muted-foreground">{formatDateTime(ctx.createdAt, locale)}</p>
            </div>
          </div>
        </section>
      )}
      <section className={card}>
        <h3 className="text-xs font-medium tracking-[0.08em] text-muted-foreground uppercase">{t("recentOrders")}</h3>
        {detail.recentOrders.length === 0 ? (
          <p className="text-muted-foreground">{t("noOrders")}</p>
        ) : (
          <ul className="flex flex-col gap-3">
            {detail.recentOrders.map((o) => (
              <li key={o.id} className="flex flex-col items-start gap-1">
                <span className="flex w-full items-center justify-between gap-2">
                  <Link href={`/admin/orders/${o.id}`} className="font-medium underline-offset-4 hover:underline">
                    {o.number}
                  </Link>
                  <span className="tabular-nums">{formatXaf(o.totalXaf)}</span>
                </span>
                <span className="flex w-full items-center justify-between gap-2">
                  <OrderStatusBadge status={o.status as OrderStatus} />
                  <span className="text-xs text-muted-foreground">{formatDateTime(o.createdAt, locale)}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </aside>
  );
}

function useVisible() {
  const [v, setV] = useState(true);
  useEffect(() => {
    const on = () => setV(document.visibilityState === "visible");
    on();
    document.addEventListener("visibilitychange", on);
    return () => document.removeEventListener("visibilitychange", on);
  }, []);
  return v;
}
