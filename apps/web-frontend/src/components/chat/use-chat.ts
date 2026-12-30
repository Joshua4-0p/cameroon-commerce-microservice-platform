"use client";

import type { ChatAck, ChatConversationView, ChatMessagePage, ChatMessageView, ChatReadEvent, ChatTypingEvent, Role } from "@repo/contracts";
import { CHAT_CLIENT_EVENTS, CHAT_NAMESPACE, CHAT_SERVER_EVENTS } from "@repo/contracts/constants";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import * as chat from "@/lib/chat";

type Realtime = typeof import("@/lib/realtime");
type SendAck = ChatAck<{ message: ChatMessageView; conversation?: ChatConversationView }>;
const RETRY_MS = 5000;

export interface UseChatOptions {
  base: chat.ChatBase;
  /** undefined: a new conversation, started by the first message with `start` as its context. */
  conversationId?: string;
  start?: { productId?: string; orderId?: string };
  me: { id: string; role: Role };
  /** The log is on screen: the peer's new messages are marked read. */
  visible: boolean;
  /** The peer's read position from the conversation view (REST); read events move it on. */
  peerReadSeq?: number;
  onStarted?: (c: ChatConversationView) => void;
  /** My read was stored: unread left in that conversation (badges). */
  onRead?: (conversationId: string, unread: number) => void;
}

/**
 * One conversation over /chat (T8a hand-off): latest page by REST, live messages, resume on every `ready` (page
 * afterSeq = the contiguous lastSeq; a skipped seq is fetched), outbox re-sent with the same clientMessageId, read
 * receipts, typing. socket.io-client is loaded with import() (U1). The admin inbox and the customer widget share it.
 */
export function useChat(o: UseChatOptions) {
  const { base, conversationId, me } = o;
  const [thread, setThread] = useState(chat.emptyThread);
  const ref = useRef(chat.emptyThread);
  const update = useCallback((f: (t: chat.Thread) => chat.Thread) => {
    ref.current = f(ref.current);
    setThread(ref.current);
  }, []);
  const [live, setLive] = useState(false);
  const liveRef = useRef(false);
  const setLiveBoth = useCallback((v: boolean) => {
    liveRef.current = v;
    setLive(v);
  }, []);
  const [slow, setSlow] = useState(false);
  /** The handshake was refused: too many chat tabs open for this user (10 sockets per user). */
  const [refused, setRefused] = useState(false);
  const [typing, setPeerTyping] = useState<{ until: number; role: Role; conversationId: string } | null>(null);
  const peerTyping = typing?.conversationId === conversationId ? typing : null;
  const rt = useRef<Realtime | null>(null);
  const idRef = useRef(conversationId);
  const started = useRef<string | undefined>(undefined);
  const loaded = useRef<Promise<void>>(Promise.resolve());
  const opts = useRef(o);
  useEffect(() => {
    opts.current = o;
  });

  // ---- latest page on (re)open; `loaded` names the load that finished (loading = not this one yet) ----
  const [reloads, setReloads] = useState(0);
  const loadKey = `${conversationId}:${reloads}`;
  const [done, setDone] = useState<{ key: string; error: boolean } | null>(null);
  const loading = !!conversationId && done?.key !== loadKey;
  const loadError = done?.key === loadKey && done.error;
  const reloadsRef = useRef(reloads);
  useEffect(() => {
    reloadsRef.current = reloads;
  }, [reloads]);
  const readSent = useRef(0);
  /** +1 whenever another conversation is opened: an ack that comes back after that is not for the thread on screen. */
  const opened = useRef(0);
  useEffect(() => {
    if (conversationId && conversationId === started.current) {
      started.current = undefined; // the thread already holds what was just started
      return;
    }
    opened.current++;
    idRef.current = conversationId;
    started.current = undefined;
    readSent.current = 0;
    update(() => chat.emptyThread);
    if (!conversationId) return;
    let stop = false;
    const key = `${conversationId}:${reloads}`;
    loaded.current = api<ChatMessagePage>(chat.messagesPath(base, conversationId))
      .then((p) => {
        if (stop) return;
        update((t) => ({ ...chat.merge(t, p.items, (p.items[0]?.seq ?? 1) - 1), older: p.hasMore }));
        setDone({ key, error: false });
      })
      .catch(() => {
        if (!stop) setDone({ key, error: true });
      });
    return () => {
      stop = true;
    };
  }, [base, conversationId, update, reloads]);

  useEffect(() => {
    if (o.peerReadSeq) update((t) => chat.peerRead(t, o.peerReadSeq!));
  }, [o.peerReadSeq, conversationId, update]);

  // ---- resume: page after the contiguous lastSeq until nothing is missing ----
  const syncing = useRef(false);
  const again = useRef(false);
  const resync = useCallback(async () => {
    if (syncing.current) {
      again.current = true;
      return;
    }
    syncing.current = true;
    try {
      await loaded.current;
      do {
        again.current = false;
        for (let page = 0; page < 100; page++) {
          const id = idRef.current;
          if (!id) break;
          const p = await api<ChatMessagePage>(chat.messagesPath(base, id, { afterSeq: ref.current.lastSeq, limit: 100 }));
          if (idRef.current !== id) break;
          update((t) => chat.merge(t, p.items));
          if (!p.items.length || (!p.hasMore && !chat.hasGap(ref.current))) break;
        }
      } while (again.current);
    } catch {
      // the next `ready` or pushed message tries again
    } finally {
      syncing.current = false;
    }
  }, [base, update]);

  // ---- outbox: sent in order, one at a time; kept until an ok ack ----
  const flushing = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const flush = useCallback(async () => {
    if (flushing.current || !liveRef.current || !rt.current) return;
    flushing.current = true;
    const later = () => {
      clearTimeout(timer.current);
      timer.current = setTimeout(() => void flush(), RETRY_MS);
    };
    try {
      for (let p = chat.nextToSend(ref.current); p && liveRef.current; p = chat.nextToSend(ref.current)) {
        const id = idRef.current;
        const sentIn = opened.current;
        const payload = id
          ? { conversationId: id, body: p.body, clientMessageId: p.clientMessageId }
          : { ...opts.current.start, body: p.body, clientMessageId: p.clientMessageId };
        const ack = (await rt.current
          .request(CHAT_NAMESPACE, id ? CHAT_CLIENT_EVENTS.send : CHAT_CLIENT_EVENTS.start, payload)
          .catch(() => undefined)) as SendAck | undefined;
        if (opened.current !== sentIn) continue; // the widget moved to another conversation meanwhile (its outbox was left behind)
        const outcome = chat.ackOutcome(ack);
        if (outcome === "wait") return later(); // UNAVAILABLE / timeout: same id again (on `ready`, or in 5 s if still connected)
        if (outcome === "slow") {
          setSlow(true);
          return later();
        }
        if (ack?.ok) {
          setSlow(false);
          if (!id && ack.conversation) {
            started.current = idRef.current = ack.conversation.id;
            setDone({ key: `${ack.conversation.id}:${reloadsRef.current}`, error: false }); // nothing to load: the thread holds it
            opts.current.onStarted?.(ack.conversation);
          }
          update((t) => chat.merge(t, [ack.message]));
        } else update((t) => chat.markFailed(t, p.clientMessageId, ack?.error.code ?? "INTERNAL"));
      }
    } finally {
      flushing.current = false;
    }
  }, [update]);

  // ---- socket ----
  useEffect(() => {
    let stop = false;
    let off: (() => void) | undefined;
    const ev = CHAT_SERVER_EVENTS;
    void import("@/lib/realtime").then((m) => {
      if (stop) return;
      rt.current = m;
      off = m.listen(CHAT_NAMESPACE, {
        on: {
          [ev.ready]: () => {
            setLiveBoth(true);
            void resync().then(flush);
          },
          [ev.unavailable]: () => setLiveBoth(false),
          [ev.message]: (msg: ChatMessageView) => {
            if (msg.conversationId !== idRef.current) return;
            if (msg.senderId !== opts.current.me.id) setPeerTyping(null); // their message is in: no longer "typing"
            update((t) => chat.merge(t, [msg]));
            if (chat.hasGap(ref.current)) void resync();
          },
          [ev.read]: (e: ChatReadEvent) => {
            if (e.conversationId !== idRef.current || e.userId === opts.current.me.id) return;
            const customer = opts.current.me.role === "CUSTOMER";
            if (customer ? e.role !== "CUSTOMER" : e.role === "CUSTOMER") update((t) => chat.peerRead(t, e.seq));
          },
          [ev.typing]: (e: ChatTypingEvent) => {
            if (e.conversationId === idRef.current && e.userId !== opts.current.me.id)
              setPeerTyping({ until: Date.now() + chat.TYPING_SHOW_MS, role: e.role, conversationId: e.conversationId });
          },
        },
        // A listener joining an already connected socket missed its `ready`: the connection counts as live then.
        onConnected: (c) => {
          setLiveBoth(c);
          if (c) {
            setRefused(false);
            void flush();
          }
        },
        onRefused: () => setRefused(true),
      });
    });
    return () => {
      stop = true;
      clearTimeout(timer.current);
      off?.();
    };
  }, [flush, resync, setLiveBoth, update]);

  // the peer's typing fades 4 s after their last event
  useEffect(() => {
    if (!typing) return;
    const t = setTimeout(() => setPeerTyping(null), Math.max(0, typing.until - Date.now()));
    return () => clearTimeout(t);
  }, [typing]);

  // ---- read receipts: on screen, up to the newest message, when it is the peer's (my own send already reads) ----
  const last = thread.messages.at(-1);
  useEffect(() => {
    const id = idRef.current;
    if (!o.visible || !live || !id || !last || last.senderId === me.id || last.seq <= readSent.current || !rt.current) return;
    readSent.current = last.seq;
    rt.current
      .request(CHAT_NAMESPACE, CHAT_CLIENT_EVENTS.read, { conversationId: id, seq: last.seq })
      .then((a) => {
        const ack = a as ChatAck<{ unread: number }>;
        if (ack.ok) opts.current.onRead?.(id, ack.unread);
        else readSent.current = 0;
      })
      .catch(() => {
        readSent.current = 0;
      });
  }, [o.visible, live, last, me.id]);

  const typingSent = useRef(0);
  return {
    thread,
    lines: chat.lines(thread, me),
    live,
    loading,
    loadError,
    slow,
    refused,
    peerTyping: peerTyping?.role ?? null,
    reload: () => setReloads((n) => n + 1),
    send(body: string) {
      const text = body.trim();
      if (!text) return false;
      update((t) => chat.queue(t, { clientMessageId: chat.newClientMessageId(), body: text, createdAt: new Date().toISOString() }));
      void flush();
      return true;
    },
    retry(clientMessageId: string) {
      update((t) => chat.unfail(t, clientMessageId));
      void flush();
    },
    discard: (clientMessageId: string) => update((t) => chat.discard(t, clientMessageId)),
    async loadOlder() {
      const id = idRef.current;
      const first = ref.current.messages[0];
      if (!id || !first) return;
      const p = await api<ChatMessagePage>(chat.messagesPath(base, id, { beforeSeq: first.seq }));
      if (idRef.current === id) update((t) => ({ ...chat.merge(t, p.items), older: p.hasMore }));
    },
    /** Call on input: at most one typing event every 2 s. */
    typing() {
      const id = idRef.current;
      const now = Date.now();
      if (!id || !chat.shouldSendTyping(typingSent.current, now)) return;
      typingSent.current = now;
      rt.current?.emit(CHAT_NAMESPACE, CHAT_CLIENT_EVENTS.typing, { conversationId: id });
    },
  };
}

export type ChatState = ReturnType<typeof useChat>;
