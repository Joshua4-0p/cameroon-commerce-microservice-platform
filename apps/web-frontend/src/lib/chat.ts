// Live chat state (Phase 8: S5, F14, F21 typing), React-free and zod-free: shared by the customer widget and the admin
// support inbox. Protocol: T8a hand-off (socket events, acks, REST) + its review: resume from the CONTIGUOUS lastSeq,
// fetch a gap when a pushed message skips seqs.
import type { ChatAck, ChatConversationPage, ChatConversationView, ChatMessageView, ChatReadEvent, Role } from "@repo/contracts";
import type { QueryClient } from "@tanstack/react-query";

/** A message the user sent that has no `ok` ack yet: shown as "sending" (or failed), re-sent with the same id. */
export interface Pending {
  clientMessageId: string;
  body: string;
  createdAt: string;
  /** Ack error code once it was refused for good (not UNAVAILABLE / RATE_LIMITED, which are retried). */
  failed?: string;
}

export interface Thread {
  /** Ordered by seq, one per id. */
  messages: ChatMessageView[];
  /**
   * Highest seq up to which every message is held, counting from the oldest one loaded: resume with afterSeq=lastSeq.
   * A pushed message beyond lastSeq + 1 leaves a gap that is fetched (`hasGap`).
   */
  lastSeq: number;
  outbox: Pending[];
  /** The peer's read position: our messages with seq <= it are "read". */
  peerReadSeq: number;
  /** Older history exists (paged with beforeSeq). */
  older: boolean;
}

export const emptyThread: Thread = { messages: [], lastSeq: 0, outbox: [], peerReadSeq: 0, older: false };

/**
 * Merges messages by id (duplicates are expected: the ack and the event, replays, resync overlap), keeps seq order,
 * drops the outbox items they answer and extends lastSeq while seqs are contiguous. `floor`: a "latest" page starts
 * after it on purpose (older history is not needed to resume), so lastSeq may jump to it.
 */
export function merge(t: Thread, items: readonly ChatMessageView[], floor?: number): Thread {
  if (!items.length && floor === undefined) return t;
  const byId = new Map(t.messages.map((m) => [m.id, m]));
  for (const m of items) byId.set(m.id, m);
  const messages = [...byId.values()].sort((a, b) => a.seq - b.seq);
  let lastSeq = Math.max(t.lastSeq, floor ?? 0);
  for (const m of messages) if (m.seq === lastSeq + 1) lastSeq = m.seq;
  const answered = new Set(items.map((m) => m.clientMessageId));
  const outbox = t.outbox.some((p) => answered.has(p.clientMessageId)) ? t.outbox.filter((p) => !answered.has(p.clientMessageId)) : t.outbox;
  return { ...t, messages, lastSeq, outbox };
}

/** A message beyond lastSeq is held, or the server says there are more: fetch afterSeq=lastSeq. */
export const hasGap = (t: Thread, serverLastSeq = 0) => Math.max(t.messages.at(-1)?.seq ?? 0, serverLastSeq) > t.lastSeq;

export const queue = (t: Thread, p: Pending): Thread => ({ ...t, outbox: [...t.outbox, p] });
export const markFailed = (t: Thread, id: string, code: string): Thread => ({
  ...t,
  outbox: t.outbox.map((p) => (p.clientMessageId === id ? { ...p, failed: code } : p)),
});
export const unfail = (t: Thread, id: string): Thread => ({ ...t, outbox: t.outbox.map((p) => (p.clientMessageId === id ? { ...p, failed: undefined } : p)) });
export const discard = (t: Thread, id: string): Thread => ({ ...t, outbox: t.outbox.filter((p) => p.clientMessageId !== id) });
export const peerRead = (t: Thread, seq: number): Thread => (seq > t.peerReadSeq ? { ...t, peerReadSeq: seq } : t);

/** The next outbox item to send (in order; failed ones wait for the user's Retry). */
export const nextToSend = (t: Thread) => t.outbox.find((p) => !p.failed);

/** One per new message; never changed on a retry. */
export const newClientMessageId = () => crypto.randomUUID();

/** Our side: the customer's own messages in the widget; every staff message in the inbox. */
export const isOurs = (senderRole: Role, customer: boolean) => (senderRole === "CUSTOMER") === customer;

export type LineStatus = "sending" | "failed" | "sent" | "read";
export interface Line {
  key: string;
  body: string;
  createdAt: string;
  ours: boolean;
  senderRole: Role;
  senderId: string;
  /** Our messages only. */
  status?: LineStatus;
  /** Why a failed one was refused (ack error code). */
  error?: string;
  clientMessageId: string;
}

/** What the log shows: the stored messages, then the outbox (sending / failed) after them. */
export function lines(t: Thread, me: { id: string; role: Role }): Line[] {
  const customer = me.role === "CUSTOMER";
  const stored = t.messages.map<Line>((m) => {
    const ours = isOurs(m.senderRole, customer);
    return {
      key: m.id,
      body: m.body,
      createdAt: m.createdAt,
      ours,
      senderRole: m.senderRole,
      senderId: m.senderId,
      status: ours ? (m.seq <= t.peerReadSeq ? "read" : "sent") : undefined,
      clientMessageId: m.clientMessageId,
    };
  });
  const pending = t.outbox.map<Line>((p) => ({
    key: p.clientMessageId,
    body: p.body,
    createdAt: p.createdAt,
    ours: true,
    senderRole: me.role,
    senderId: me.id,
    status: p.failed ? "failed" : "sending",
    error: p.failed,
    clientMessageId: p.clientMessageId,
  }));
  return [...stored, ...pending];
}

/** What to do with a send/start ack. A rejected emitWithAck (not connected, timeout) counts as UNAVAILABLE. */
export function ackOutcome(ack: ChatAck | undefined): "ok" | "wait" | "slow" | "failed" {
  if (ack?.ok) return "ok";
  const code = ack?.error.code ?? "UNAVAILABLE";
  return code === "UNAVAILABLE" ? "wait" : code === "RATE_LIMITED" ? "slow" : "failed";
}
export const UNAVAILABLE_ACK = { ok: false, error: { code: "UNAVAILABLE", message: "not connected" } } as const satisfies ChatAck;

// ---- Typing (F21): send at most every 2 s while typing; show the peer's for ~4 s after their last one ----
export const TYPING_SEND_MS = 2000;
export const TYPING_SHOW_MS = 4000;
export const shouldSendTyping = (lastSent: number, now: number) => now - lastSent >= TYPING_SEND_MS;
export const typingVisible = (until: number, now: number) => until > now;

// ---- Conversation lists (inbox, My messages): live patches from socket events ----

/**
 * A pushed `conversation`: only status, assignee, lastSeq, lastMessageAt and context are taken (its unread,
 * peerReadSeq, customerOnline and lastMessage are not meaningful). `refetch`: it is new to this list or changed
 * status or assignee, so the view it belongs to (unassigned / mine / closed...) may have changed.
 */
export function listConversation(items: readonly ChatConversationView[], c: ChatConversationView): { items: ChatConversationView[]; refetch: boolean } {
  const old = items.find((i) => i.id === c.id);
  if (!old) return { items: [...items], refetch: true };
  const patched = { ...old, status: c.status, assignedAgentId: c.assignedAgentId, lastSeq: c.lastSeq, lastMessageAt: c.lastMessageAt, context: c.context ?? old.context };
  const next = items.map((i) => (i.id === c.id ? patched : i)).sort((a, b) => Date.parse(b.lastMessageAt) - Date.parse(a.lastMessageAt));
  return { items: next, refetch: old.status !== c.status || old.assignedAgentId !== c.assignedAgentId };
}

/** A pushed `message`: becomes the row's last message; +1 unread when it is someone else's and not on screen. Once per seq. */
export function listMessage(items: readonly ChatConversationView[], m: ChatMessageView, me: string, onScreen?: string): ChatConversationView[] {
  return items.map((i) => {
    if (i.id !== m.conversationId || m.seq <= (i.lastMessage?.seq ?? 0)) return i;
    const unread = m.senderId !== me && m.conversationId !== onScreen ? i.unread + 1 : i.unread;
    return { ...i, lastMessage: m, unread, lastSeq: Math.max(i.lastSeq, m.seq) };
  });
}

/**
 * A `read` event. Mine (another tab, or this one): read to the end clears the badge. The peer's: their read position
 * (staff see the customer's). Staff colleagues' reads change nothing here.
 */
export function listRead(items: readonly ChatConversationView[], e: ChatReadEvent, me: { id: string; role: Role }): ChatConversationView[] {
  return items.map((i) => {
    if (i.id !== e.conversationId) return i;
    if (e.userId === me.id) return e.seq >= i.lastSeq ? { ...i, unread: 0 } : i;
    const peer = me.role === "CUSTOMER" ? e.role !== "CUSTOMER" : e.role === "CUSTOMER";
    return peer && e.seq > i.peerReadSeq ? { ...i, peerReadSeq: e.seq } : i;
  });
}

/** The ack of my own `read`: what is left unread in that conversation. */
export const listUnread = (items: readonly ChatConversationView[], id: string, unread: number) => items.map((i) => (i.id === id ? { ...i, unread } : i));

// ---- Staff rights (T8a ruling, re-checked by the server): the UI hides what would be refused ----

/**
 * Send, type, assign and close: an ADMIN in any open conversation; a SUPPORT_AGENT only in an unassigned one or their
 * own (a colleague's is PERMISSION_DENIED). Closed conversations take no staff action.
 */
export function staffCanAct(c: Pick<ChatConversationView, "status" | "assignedAgentId">, me: { id: string; role: Role }): boolean {
  if (c.status !== "OPEN") return false;
  return me.role === "ADMIN" || (me.role === "SUPPORT_AGENT" && (!c.assignedAgentId || c.assignedAgentId === me.id));
}

/** REST paths: customers under /me, staff under /admin. */
export type ChatBase = "/me" | "/admin";
export function messagesPath(base: ChatBase, id: string, q: { afterSeq?: number; beforeSeq?: number; limit?: number } = {}) {
  const qs = new URLSearchParams({ limit: String(q.limit ?? 50) });
  if (q.afterSeq !== undefined) qs.set("afterSeq", String(q.afterSeq));
  if (q.beforeSeq !== undefined) qs.set("beforeSeq", String(q.beforeSeq));
  return `${base}/conversations/${encodeURIComponent(id)}/messages?${qs}`;
}

/** TanStack Query keys of the admin inbox (and the sidebar's unassigned badge). */
export const CHAT_KEYS = {
  all: ["chat"] as const,
  lists: ["chat", "list"] as const,
  list: (view: string) => ["chat", "list", view] as const,
  unassigned: ["chat", "unassigned"] as const,
  detail: (id: string) => ["chat", "detail", id] as const,
  agents: ["chat", "agents"] as const,
};
/** Applies a change to every loaded inbox list (all views). */
export const patchLists = (qc: QueryClient, f: (items: ChatConversationView[]) => ChatConversationView[]) =>
  qc.setQueriesData<ChatConversationPage>({ queryKey: CHAT_KEYS.lists }, (p) => p && { ...p, items: f(p.items) });
/** The inbox tabs (plan Phase 8: unassigned / mine / all). */
export const INBOX_VIEWS = ["unassigned", "mine", "all"] as const;
export type InboxView = (typeof INBOX_VIEWS)[number];
