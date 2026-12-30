"use client";

import type { ChatConversationPage, ChatConversationView, ChatMessageView } from "@repo/contracts";
import { CHAT_NAMESPACE, CHAT_SERVER_EVENTS } from "@repo/contracts/constants";
import { Inbox, MessageCircle, X } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { type DockState, dock } from "@/components/chat/chat-dock";
import { ChatPane } from "@/components/chat/chat-pane";
import { useChat } from "@/components/chat/use-chat";
import { useUser } from "@/components/session-provider";
import { BookCover } from "@/components/shop/book-cover";
import { ApiRequestError, api } from "@/lib/api";

const pageVisible = {
  subscribe(l: () => void) {
    document.addEventListener("visibilitychange", l);
    return () => document.removeEventListener("visibilitychange", l);
  },
  get: () => document.visibilityState === "visible",
};

const iconBtn =
  "inline-flex size-10 shrink-0 items-center justify-center rounded-full outline-none hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring [&_svg]:size-5";

/**
 * The customer's chat widget (lazy chunk of ChatDock): a launcher button with the unread count and a non-modal panel
 * with the conversation. Opened on a product or an order, it continues that subject's open conversation, or starts one
 * with the first message. Esc or the close button folds it back into the launcher; focus returns to what opened it.
 */
export default function ChatWidget({ state }: { state: DockState }) {
  const t = useTranslations("chat");
  const user = useUser()!;
  const router = useRouter();
  const pathname = usePathname();
  const target = state.target!;
  const open = state.open;
  const visible = useSyncExternalStore(pageVisible.subscribe, pageVisible.get, () => false);
  const [convState, setConv] = useState<ChatConversationView | null>(null);
  const conv = convState && convState.id === target.conversationId ? convState : null;
  const [unseen, setUnseen] = useState(0);
  // folded -> open: the launcher's count starts again (state adjusted while rendering, not in an effect)
  const [wasOpenState, setWasOpenState] = useState(open);
  if (wasOpenState !== open) {
    setWasOpenState(open);
    if (open) setUnseen(0);
  }
  const [elsewhere, setElsewhere] = useState<string | null>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const launcher = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const me = { id: user.id, role: user.role };

  // Which conversation: the one named, else the open one about this book / order, else a new one (first message).
  const [attempt, setAttempt] = useState(0);
  const key = `${JSON.stringify(target)}:${attempt}`;
  const [resolved, setResolved] = useState<{ key: string; error: boolean } | null>(null);
  const resolving = !target.conversationId && resolved?.key !== key;
  const resolveError = !!target.conversationId && resolved?.key === key && resolved.error;
  useEffect(() => {
    let stop = false;
    const id = target.conversationId;
    if (id) {
      if (convState?.id === id) return;
      api<ChatConversationView>(`/me/conversations/${encodeURIComponent(id)}`)
        .then((c) => {
          if (stop) return;
          setConv(c);
          setResolved({ key, error: false });
        })
        .catch((e: unknown) => {
          if (stop) return;
          if (e instanceof ApiRequestError && e.status === 404) dock.set({ target: null, open: false });
          else setResolved({ key, error: true });
        });
    } else {
      api<ChatConversationPage>("/me/conversations?pageSize=50")
        .then((p) => {
          if (stop) return;
          const same = (c: ChatConversationView) =>
            c.status === "OPEN" && (target.productId ? c.productId === target.productId : target.orderId ? c.orderId === target.orderId : !c.productId && !c.orderId);
          const found = p.items.find(same);
          if (found) dock.set({ target: { ...target, conversationId: found.id } });
        })
        .catch(() => undefined) // a new conversation then
        .finally(() => !stop && setResolved({ key, error: false }));
    }
    return () => {
      stop = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- key covers target and attempt; convState only skips a refetch
  }, [key]);

  const chat = useChat({
    base: "/me",
    conversationId: target.conversationId,
    start: { productId: target.productId, orderId: target.orderId },
    me,
    visible: open && visible,
    peerReadSeq: conv?.peerReadSeq,
    onStarted: (c) => {
      setConv(c);
      dock.set({ target: { ...target, conversationId: c.id } });
    },
    onRead: () => pathname === "/account/messages" && router.refresh(), // its unread badges
  });

  // Status changes (closed / reopened) of this conversation; staff messages while folded, or in another conversation.
  const current = useRef({ id: target.conversationId, open });
  useEffect(() => {
    current.current = { id: target.conversationId, open };
  }, [target.conversationId, open]);
  useEffect(() => {
    let stop = false;
    let off: (() => void) | undefined;
    const counted = new Set<string>();
    void import("@/lib/realtime").then(({ listen }) => {
      if (stop) return;
      off = listen(CHAT_NAMESPACE, {
        on: {
          [CHAT_SERVER_EVENTS.conversation]: (c: ChatConversationView) =>
            c.id === current.current.id &&
            setConv((old) => old && { ...old, status: c.status, assignedAgentId: c.assignedAgentId, lastSeq: c.lastSeq, lastMessageAt: c.lastMessageAt, context: c.context ?? old.context }),
          [CHAT_SERVER_EVENTS.message]: (m: ChatMessageView) => {
            if (m.senderRole === "CUSTOMER" || counted.has(m.id)) return;
            counted.add(m.id);
            if (m.conversationId !== current.current.id) setElsewhere(m.conversationId);
            else if (!current.current.open) setUnseen((n) => n + 1);
          },
        },
      });
    });
    return () => {
      stop = true;
      off?.();
    };
  }, []);

  // Focus: the composer on open; back to the opener (or the launcher) on close.
  const wasOpen = useRef(open);
  useEffect(() => {
    if (open && !wasOpen.current) composer.current?.focus();
    if (!open && wasOpen.current) (dock.takeOpener() ?? launcher.current)?.focus();
    wasOpen.current = open;
  }, [open]);
  useEffect(() => {
    if (open && !resolving) composer.current?.focus(); // first open (mount) or once the conversation is known
  }, [open, resolving]);

  const close = () => dock.set({ open: false });
  const ctx = conv?.context;
  const subject =
    ctx?.kind === "product" ? (
      <Link href={`/p/${ctx.slug}`} className="underline-offset-4 hover:underline">
        {ctx.title}
      </Link>
    ) : ctx?.kind === "order" ? (
      <Link href={`/account/orders/${ctx.orderId}`} className="underline-offset-4 hover:underline">
        {t("orderSubject", { number: ctx.number })}
      </Link>
    ) : target.title ? (
      target.orderId ? (
        t("orderSubject", { number: target.title })
      ) : (
        target.title
      )
    ) : (
      t("generalSubject")
    );

  return (
    <>
      {open && (
        <section
          role="dialog"
          aria-modal="false"
          aria-labelledby={titleId}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              close();
            }
          }}
          className="fixed inset-x-2 top-2 bottom-20 z-40 flex flex-col overflow-hidden rounded-xl border border-border bg-background shadow-xl sm:inset-auto sm:right-8 sm:bottom-24 sm:h-[min(560px,calc(100dvh-8rem))] sm:w-[380px]"
        >
          <header className="flex items-center gap-3 border-b border-border p-3">
            {ctx?.imageUrl && <BookCover src={ctx.imageUrl} alt="" sizes="40px" className="w-10 shrink-0" />}
            <div className="min-w-0 flex-1">
              <h2 id={titleId} className="text-base font-medium">
                {t("title")}
              </h2>
              <p className="truncate text-sm text-muted-foreground">{subject}</p>
            </div>
            <Link href="/account/messages" aria-label={t("allConversations")} title={t("allConversations")} className={iconBtn}>
              <Inbox strokeWidth={1.5} aria-hidden />
            </Link>
            <button type="button" onClick={close} aria-label={t("minimise")} className={iconBtn}>
              <X strokeWidth={1.5} aria-hidden />
            </button>
          </header>
          {elsewhere && elsewhere !== target.conversationId && (
            <p className="flex items-center justify-between gap-2 border-b border-border bg-info/10 px-4 py-2 text-sm">
              {t("elsewhere")}
              <button
                type="button"
                onClick={() => {
                  setElsewhere(null);
                  dock.set({ target: { conversationId: elsewhere } });
                }}
                className="shrink-0 font-medium underline underline-offset-4 outline-none focus-visible:ring-[3px] focus-visible:ring-ring"
              >
                {t("openIt")}
              </button>
            </p>
          )}
          {resolveError ? (
            <div role="alert" className="m-auto flex flex-col items-center gap-2 p-4 text-sm">
              <p className="text-danger">{t("loadError")}</p>
              <button type="button" onClick={() => setAttempt((n) => n + 1)} className="underline underline-offset-4">
                {t("retry")}
              </button>
            </div>
          ) : (
            <ChatPane
              chat={chat}
              label={t("logLabel")}
              typingText={t("staffTyping")}
              composerRef={composer}
              disabled={resolving ? t("loading") : undefined}
              intro={<p className="m-auto max-w-64 text-center text-sm text-muted-foreground">{t("intro")}</p>}
              notice={conv?.status === "CLOSED" ? t("closedCustomer") : undefined}
            />
          )}
        </section>
      )}
      <button
        ref={launcher}
        type="button"
        aria-label={unseen ? t("launcherUnread", { count: unseen }) : t("launcher")}
        aria-expanded={open}
        onClick={() => (open ? close() : dock.set({ open: true }))}
        className="fixed right-4 bottom-4 z-40 inline-flex size-14 items-center justify-center rounded-full bg-black text-white shadow-lg outline-none hover:bg-black/85 focus-visible:ring-[3px] focus-visible:ring-ring focus-visible:ring-offset-2 md:right-8 md:bottom-8 [&_svg]:size-6"
      >
        {open ? <X strokeWidth={1.5} aria-hidden /> : <MessageCircle strokeWidth={1.5} aria-hidden />}
        {unseen > 0 && !open && (
          <span aria-hidden className="absolute -top-1 -right-1 min-w-5 rounded-full bg-brand-500 px-1 text-center text-xs leading-5 font-medium text-black tabular-nums">
            {unseen > 99 ? "99+" : unseen}
          </span>
        )}
      </button>
    </>
  );
}
