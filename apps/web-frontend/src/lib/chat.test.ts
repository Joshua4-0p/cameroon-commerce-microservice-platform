import type { ChatConversationView, ChatMessageView } from "@repo/contracts";
import { describe, expect, it } from "vitest";
import {
  ackOutcome,
  discard,
  emptyThread,
  hasGap,
  lines,
  listConversation,
  listMessage,
  listRead,
  listUnread,
  markFailed,
  merge,
  messagesPath,
  nextToSend,
  peerRead,
  queue,
  shouldSendTyping,
  staffCanAct,
  type Thread,
  TYPING_SHOW_MS,
  typingVisible,
  unfail,
} from "./chat";

const C = "c1";
const msg = (seq: number, over: Partial<ChatMessageView> = {}): ChatMessageView => ({
  id: `m${seq}`,
  conversationId: C,
  seq,
  senderId: "cust",
  senderRole: "CUSTOMER",
  body: `b${seq}`,
  clientMessageId: `client-${seq}`,
  createdAt: `2026-12-17T10:00:${String(seq).padStart(2, "0")}.000Z`,
  ...over,
});
const seqs = (t: Thread) => t.messages.map((m) => m.seq);
const customer = { id: "cust", role: "CUSTOMER" as const };

describe("optimistic send, ack and dedupe", () => {
  it("a sent message shows as sending, becomes sent on the ok ack, and its echo event changes nothing", () => {
    let t = queue(emptyThread, { clientMessageId: "client-1", body: "Bonjour", createdAt: "2026-12-17T10:00:00.000Z" });
    expect(lines(t, customer).map((l) => [l.body, l.status])).toEqual([["Bonjour", "sending"]]);
    expect(nextToSend(t)?.clientMessageId).toBe("client-1");

    t = merge(t, [msg(1, { body: "Bonjour" })]); // the ack's message
    expect(t.outbox).toEqual([]);
    expect(lines(t, customer).map((l) => [l.body, l.status])).toEqual([["Bonjour", "sent"]]);
    const again = merge(t, [msg(1, { body: "Bonjour" })]); // the same message as a live event
    expect(again.messages).toHaveLength(1);
    expect(again.lastSeq).toBe(1);
  });

  it("read once the peer's read position reaches it; only our side gets a status", () => {
    let t = merge(emptyThread, [msg(1), msg(2, { senderId: "agent", senderRole: "SUPPORT_AGENT" }), msg(3)]);
    t = peerRead(t, 1);
    expect(lines(t, customer).map((l) => l.status)).toEqual(["read", undefined, "sent"]);
    expect(peerRead(t, 0)).toBe(t); // never backwards
    // the agent's view of the same thread: staff messages are ours, the customer's read position marks them read
    const agent = { id: "agent", role: "SUPPORT_AGENT" as const };
    expect(lines(peerRead(t, 2), agent).map((l) => [l.ours, l.status])).toEqual([
      [false, undefined],
      [true, "read"],
      [false, undefined],
    ]);
  });

  it("a refused message is kept as failed (not re-sent) until Retry; it can be discarded", () => {
    let t = queue(emptyThread, { clientMessageId: "a1234567", body: "x", createdAt: "" });
    t = queue(t, { clientMessageId: "b1234567", body: "y", createdAt: "" });
    t = markFailed(t, "a1234567", "INVALID_ARGUMENT");
    expect(lines(t, customer).map((l) => [l.status, l.error])).toEqual([
      ["failed", "INVALID_ARGUMENT"], // the reason is shown (and no Retry for it)
      ["sending", undefined],
    ]);
    expect(nextToSend(t)?.clientMessageId).toBe("b1234567");
    expect(nextToSend(unfail(t, "a1234567"))?.clientMessageId).toBe("a1234567"); // retried with the same id
    expect(discard(t, "a1234567").outbox.map((p) => p.clientMessageId)).toEqual(["b1234567"]);
  });

  it("ack outcomes: UNAVAILABLE or no ack waits for the next ready, RATE_LIMITED slows down, others fail", () => {
    expect(ackOutcome({ ok: true })).toBe("ok");
    expect(ackOutcome(undefined)).toBe("wait");
    expect(ackOutcome({ ok: false, error: { code: "UNAVAILABLE", message: "" } })).toBe("wait");
    expect(ackOutcome({ ok: false, error: { code: "RATE_LIMITED", message: "" } })).toBe("slow");
    for (const code of ["INVALID_ARGUMENT", "NOT_FOUND", "PERMISSION_DENIED", "FAILED_PRECONDITION", "INTERNAL"] as const)
      expect(ackOutcome({ ok: false, error: { code, message: "" } })).toBe("failed");
  });
});

describe("resume merge: contiguous lastSeq, no gaps, no duplicates", () => {
  it("a latest page starts at its floor; pushed messages extend lastSeq only while contiguous", () => {
    let t = merge(emptyThread, [msg(51), msg(52), msg(53)], 50); // latest page, older history not loaded
    expect(t.lastSeq).toBe(53);
    expect(hasGap(t)).toBe(false);
    t = merge(t, [msg(55)]); // 54 was missed
    expect(t.lastSeq).toBe(53); // resume from 53, not 55
    expect(hasGap(t)).toBe(true);
    t = merge(t, [msg(54), msg(55)]); // the gap fetch (afterSeq=53) overlaps what is held
    expect(seqs(t)).toEqual([51, 52, 53, 54, 55]);
    expect(t.lastSeq).toBe(55);
    expect(hasGap(t)).toBe(false);
  });

  it("an empty conversation resumes from 0; the server's lastSeq beyond ours is a gap too", () => {
    const t = merge(emptyThread, [], 0);
    expect(t.lastSeq).toBe(0);
    expect(hasGap(t, 2)).toBe(true);
  });

  it("resync pages after a reconnect merge with live events in any order, without duplicates", () => {
    let t = merge(emptyThread, [msg(1), msg(2)], 0);
    t = merge(t, [msg(4)]); // live event before the resync page arrives
    t = merge(t, [msg(3), msg(4), msg(5)]); // GET afterSeq=2
    t = merge(t, [msg(5)]);
    expect(seqs(t)).toEqual([1, 2, 3, 4, 5]);
    expect(t.lastSeq).toBe(5);
  });

  it("older history (beforeSeq) is prepended without moving lastSeq", () => {
    let t = merge(emptyThread, [msg(3), msg(4)], 2);
    t = merge(t, [msg(1), msg(2)]);
    expect(seqs(t)).toEqual([1, 2, 3, 4]);
    expect(t.lastSeq).toBe(4);
  });

  it("an outbox item re-sent after a reconnect is answered by the stored message (same clientMessageId)", () => {
    let t = queue(merge(emptyThread, [msg(1)], 0), { clientMessageId: "client-2", body: "b2", createdAt: "" });
    t = merge(t, [msg(2)]); // fetched by the resync: the server had it before the connection dropped
    expect(t.outbox).toEqual([]);
    expect(lines(t, customer).filter((l) => l.body === "b2")).toHaveLength(1);
  });
});

const conv = (id: string, over: Partial<ChatConversationView> = {}): ChatConversationView => ({
  id,
  customerId: "cust",
  customerName: "Awa",
  status: "OPEN",
  lastSeq: 1,
  lastMessageAt: "2026-12-17T10:00:00.000Z",
  createdAt: "2026-12-17T10:00:00.000Z",
  unread: 0,
  peerReadSeq: 0,
  customerOnline: true,
  lastMessage: msg(1),
  ...over,
});

describe("conversation lists: unread counts and live patches", () => {
  const agent = { id: "agent", role: "SUPPORT_AGENT" as const };

  it("someone else's message adds one unread once, not on screen; mine or the open one do not", () => {
    let items = [conv(C), conv("c2")];
    items = listMessage(items, msg(2), agent.id);
    items = listMessage(items, msg(2), agent.id); // the same event twice
    expect(items[0].unread).toBe(1);
    expect(items[0].lastMessage?.seq).toBe(2);
    items = listMessage(items, msg(3, { senderId: "agent", senderRole: "SUPPORT_AGENT" }), agent.id);
    expect(items[0].unread).toBe(1);
    items = listMessage(items, msg(4), agent.id, C);
    expect(items[0].unread).toBe(1);
    expect(items[1].unread).toBe(0);
  });

  it("my read to the end clears the badge; the read ack sets what is left; the peer's read moves peerReadSeq", () => {
    let items = [conv(C, { unread: 3, lastSeq: 5 })];
    items = listRead(items, { conversationId: C, userId: "agent", role: "SUPPORT_AGENT", seq: 4 }, agent);
    expect(items[0].unread).toBe(3);
    items = listUnread(items, C, 1);
    expect(items[0].unread).toBe(1);
    items = listRead(items, { conversationId: C, userId: "agent", role: "SUPPORT_AGENT", seq: 5 }, agent);
    expect(items[0].unread).toBe(0);
    items = listRead(items, { conversationId: C, userId: "cust", role: "CUSTOMER", seq: 5 }, agent);
    expect(items[0].peerReadSeq).toBe(5);
    items = listRead(items, { conversationId: C, userId: "other", role: "ADMIN", seq: 9 }, agent);
    expect(items[0].peerReadSeq).toBe(5); // a colleague's read is not the customer's
  });

  it("a pushed conversation keeps our unread, peerReadSeq, online and lastMessage; a new one or a new assignee refetches", () => {
    const items = [conv("old", { lastMessageAt: "2026-12-17T09:00:00.000Z" }), conv(C, { unread: 2, peerReadSeq: 1 })];
    const pushed = conv(C, { unread: 0, peerReadSeq: 0, customerOnline: false, lastMessage: undefined, lastSeq: 7, lastMessageAt: "2026-12-17T11:00:00.000Z" });
    const r = listConversation(items, pushed);
    expect(r.refetch).toBe(false);
    expect(r.items[0]).toMatchObject({ id: C, unread: 2, peerReadSeq: 1, customerOnline: true, lastSeq: 7, lastMessage: msg(1) });
    expect(listConversation(items, { ...pushed, assignedAgentId: "agent" }).refetch).toBe(true);
    expect(listConversation(items, { ...pushed, status: "CLOSED" }).refetch).toBe(true);
    expect(listConversation(items, conv("new")).refetch).toBe(true);
  });
});

describe("typing indicator", () => {
  it("sends at most every 2 s and shows the peer's for 4 s after their last event", () => {
    expect(shouldSendTyping(0, 10_000)).toBe(true);
    expect(shouldSendTyping(10_000, 11_999)).toBe(false);
    expect(shouldSendTyping(10_000, 12_000)).toBe(true);
    const until = 10_000 + TYPING_SHOW_MS;
    expect(typingVisible(until, 13_999)).toBe(true);
    expect(typingVisible(until, 14_000)).toBe(false);
  });
});

describe("staff rights (UI mirror of the server rule)", () => {
  it("an agent acts in unassigned or own open conversations; an admin in any open one; nobody in a closed one", () => {
    const agent = { id: "a1", role: "SUPPORT_AGENT" as const };
    const admin = { id: "ad", role: "ADMIN" as const };
    expect(staffCanAct({ status: "OPEN" }, agent)).toBe(true);
    expect(staffCanAct({ status: "OPEN", assignedAgentId: "a1" }, agent)).toBe(true);
    expect(staffCanAct({ status: "OPEN", assignedAgentId: "a2" }, agent)).toBe(false);
    expect(staffCanAct({ status: "OPEN", assignedAgentId: "a2" }, admin)).toBe(true);
    expect(staffCanAct({ status: "CLOSED" }, admin)).toBe(false);
    expect(staffCanAct({ status: "OPEN" }, { id: "x", role: "INVENTORY_MANAGER" })).toBe(false);
  });
});

it("message paths: resume, older history, latest", () => {
  expect(messagesPath("/me", "c 1", { afterSeq: 4, limit: 100 })).toBe("/me/conversations/c%201/messages?limit=100&afterSeq=4");
  expect(messagesPath("/admin", "c1", { beforeSeq: 10 })).toBe("/admin/conversations/c1/messages?limit=50&beforeSeq=10");
  expect(messagesPath("/admin", "c1")).toBe("/admin/conversations/c1/messages?limit=50");
});
