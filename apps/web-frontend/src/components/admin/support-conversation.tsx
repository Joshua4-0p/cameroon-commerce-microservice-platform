"use client";

import type { ChatConversationDetail, ChatConversationView, Role } from "@repo/contracts";
import type { OrderStatus } from "@repo/contracts/constants";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ChevronDown } from "lucide-react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { DropdownMenu } from "radix-ui";
import { OrderStatusBadge } from "@/components/account/orders";
import { toast } from "@/components/admin/toast";
import { ChatPane } from "@/components/chat/chat-pane";
import { useChat } from "@/components/chat/use-chat";
import { BookCover } from "@/components/shop/book-cover";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ApiRequestError, api } from "@/lib/api";
import { CHAT_KEYS, listUnread, patchLists, staffCanAct } from "@/lib/chat";
import { formatXaf } from "@/lib/format";
import { formatDateTime } from "@/lib/orders";
import { cn } from "@/lib/utils";

export type Agent = { id: string; fullName: string; role: Role };
export type Me = { id: string; role: Role };
const focus = "outline-none focus-visible:ring-[3px] focus-visible:ring-ring";
// Radix AlertDialog: fetched when an agent first asks to close a conversation (U1).
const ConfirmDialog = lazy(() => import("@/components/admin/details").then((m) => ({ default: m.ConfirmDialog })));

/** Admin > Messages, the selected conversation (lazy chunk of the inbox): log + composer, assign / close, context sidebar. */
export default function Conversation({ id, me, agents, nameOf, onBack }: { id: string; me: Me; agents: Agent[]; nameOf: (id?: string) => string | undefined; onBack: () => void }) {
  const t = useTranslations("chat");
  const te = useTranslations("errors");
  const qc = useQueryClient();
  const detail = useQuery({ queryKey: CHAT_KEYS.detail(id), queryFn: () => api<ChatConversationDetail>(`/admin/conversations/${encodeURIComponent(id)}`), staleTime: 0 });
  const c = detail.data?.conversation;
  const [closing, setClosing] = useState<boolean | null>(null); // null: never asked, the dialog is not loaded
  const visible = useVisible();
  // Below lg the list hides when a conversation opens, taking the focused row with it: focus moves to the heading.
  const heading = useRef<HTMLHeadingElement>(null);
  const shown = !!c;
  useEffect(() => {
    const a = document.activeElement;
    if (shown && (!(a instanceof HTMLElement) || a === document.body || !a.checkVisibility())) heading.current?.focus();
  }, [shown]);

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
            <h2 ref={heading} tabIndex={-1} className="flex items-center gap-2 text-base font-medium outline-none">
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
      {closing !== null && (
        <Suspense fallback={null}>
          <ConfirmDialog
            open={closing}
            onOpenChange={setClosing}
            title={t("closeTitle", { name })}
            consequence={t("closeConsequence")}
            confirmLabel={t("close")}
            pending={close.isPending}
            onConfirm={() => close.mutate()}
          />
        </Suspense>
      )}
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
