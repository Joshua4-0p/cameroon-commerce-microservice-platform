// Chat against the dev DB (CI: a Neon branch) and the local Redis, with fake product/order/auth clients. Users are
// random ids; their conversations (messages cascade), read pointers and audit rows are deleted afterwards.
import { randomUUID } from "node:crypto";
import { status } from "@grpc/grpc-js";
import type { chat } from "@repo/proto";
import { PrismaService } from "@repo/service-kit";
import { of, Subject, throwError } from "rxjs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { type Caller, ChatController } from "./chat";
import { ChatHub } from "./hub";

const [custA, custB, agent1, agent2, admin, invMgr, retired] = Array.from({ length: 7 }, () => randomUUID());
const users = [custA, custB, agent1, agent2, admin, invMgr, retired];
const A: Caller = { userId: custA, role: "CUSTOMER" };
const B: Caller = { userId: custB, role: "CUSTOMER" };
const AG1: Caller = { userId: agent1, role: "SUPPORT_AGENT" };
const AG2: Caller = { userId: agent2, role: "SUPPORT_AGENT" };
const ADM: Caller = { userId: admin, role: "ADMIN" };
const INV: Caller = { userId: invMgr, role: "INVENTORY_MANAGER" };
const [PRODUCT, ORDER] = [randomUUID(), randomUUID()];

const notFound = (what: string) => throwError(() => ({ code: status.NOT_FOUND, details: `${what} not found` }));
const directory: Record<string, { fullName: string; role: string; isActive: boolean }> = {
  [custA]: { fullName: "Awa Test", role: "CUSTOMER", isActive: true },
  [agent1]: { fullName: "Agent One", role: "SUPPORT_AGENT", isActive: true },
  [agent2]: { fullName: "Agent Two", role: "SUPPORT_AGENT", isActive: true },
  [admin]: { fullName: "Admin", role: "ADMIN", isActive: true },
  [invMgr]: { fullName: "Stock", role: "INVENTORY_MANAGER", isActive: true },
  [retired]: { fullName: "Gone", role: "SUPPORT_AGENT", isActive: false },
};
const fakes = {
  product: {
    getProduct: vi.fn(({ idOrSlug }: { idOrSlug: string }) =>
      idOrSlug === PRODUCT ? of({ id: PRODUCT, slug: "l-enfant-noir", title: "L'Enfant noir", imageUrls: ["https://img/1.jpg"], priceXaf: 6500 }) : notFound("Product"),
    ),
  },
  order: {
    getOrder: vi.fn(({ id, userId }: { id: string; userId?: string }) =>
      id === ORDER && userId === custA
        ? of({ id: ORDER, number: "CMD-00042", status: "PAID", totalXaf: 13000, createdAt: "2026-12-01T10:00:00.000Z", items: [{ quantity: 2, imageUrl: "https://img/2.jpg" }] })
        : notFound("Order"),
    ),
  },
  auth: { getUser: vi.fn(({ id }: { id: string }) => (directory[id] ? of({ id, ...directory[id] }) : notFound("User"))) },
};
const client = (svc: object) => ({ getService: () => svc }) as never;

const prisma = new PrismaService();
const channel = `chat:test:${randomUUID()}`;
const newHub = () => Object.assign(new ChatHub(), { channel });
const hub = newHub();
const ctl = new ChatController(prisma, hub, client(fakes.product), client(fakes.order), client(fakes.auth));
const hub2 = newHub(); // a second messaging-service replica
const ctl2 = new ChatController(prisma, hub2, client(fakes.product), client(fakes.order), client(fakes.auth));

let n = 0;
const cmid = () => `t${Date.now().toString(36)}${(n++).toString(36)}xx`;
const code = async (p: Promise<unknown>) => p.then(() => "OK", (e: { getError?: () => { code: number } }) => status[e.getError?.().code ?? -1] ?? String(e));

/** A Connect stream as the gateway drives it: hello first, then events; `got` collects what the service sends. */
function stream(c: ChatController, who: Caller) {
  const input = new Subject<chat.ClientEvent>();
  const got: chat.ServerEvent[] = [];
  let ended = false;
  const sub = c.connect(input).subscribe({ next: (e) => got.push(e), complete: () => (ended = true), error: () => (ended = true) });
  let req = 0;
  const send = (e: Partial<chat.ClientEvent>) => input.next({ userId: who.userId, role: who.role, requestId: "", ...e });
  return {
    got,
    input,
    sub,
    ended: () => ended,
    hello: () => send({ hello: {} }),
    raw: send,
    /** Sends with a request id and resolves with its Ack. */
    ask: async (e: Partial<chat.ClientEvent>) => {
      const requestId = `r${++req}`;
      send({ ...e, requestId });
      await vi.waitFor(() => expect(got.some((g) => g.ack?.requestId === requestId)).toBe(true), { timeout: 10_000 });
      return got.find((g) => g.ack?.requestId === requestId)!.ack!;
    },
    messages: () => got.filter((g) => g.message).map((g) => g.message!),
  };
}

beforeAll(async () => {
  for (const c of [ctl, ctl2]) c.onModuleInit();
  for (const h of [hub, hub2]) h.onModuleInit();
  await Promise.all([hub.ready, hub2.ready]);
});

afterAll(async () => {
  if (process.env.DATABASE_URL) {
    await prisma.db.conversation.deleteMany({ where: { customerId: { in: users } } });
    await prisma.db.conversationRead.deleteMany({ where: { userId: { in: users } } });
    await prisma.db.messagingAuditLog.deleteMany({ where: { actorId: { in: users } } });
  }
  await Promise.all([hub.onModuleDestroy(), hub2.onModuleDestroy()]);
  await prisma.onModuleDestroy();
});

describe.skipIf(!process.env.DATABASE_URL)("chat against the database and Redis", () => {
  it("start: product or own-order context snapshot; someone else's order is NOT_FOUND; staff cannot start; a replay adds nothing", async () => {
    const p = await ctl.start(A, { productId: PRODUCT, firstMessage: "  Is it in stock?  ", clientMessageId: cmid() });
    expect(p.message).toMatchObject({ seq: 1, body: "Is it in stock?", senderRole: "CUSTOMER" });
    expect(p.conversation).toMatchObject({ customerId: custA, customerName: "Awa Test", productId: PRODUCT, status: "OPEN", lastSeq: 1, unreadCount: 0 });
    expect(JSON.parse(p.conversation.contextJson)).toEqual({ kind: "product", productId: PRODUCT, slug: "l-enfant-noir", title: "L'Enfant noir", imageUrl: "https://img/1.jpg", priceXaf: 6500 });

    const id = cmid();
    const o = await ctl.start(A, { orderId: ORDER, firstMessage: "Where is my order?", clientMessageId: id });
    expect(JSON.parse(o.conversation.contextJson)).toMatchObject({ kind: "order", orderId: ORDER, number: "CMD-00042", itemCount: 2, totalXaf: 13000 });
    const again = await ctl.start(A, { orderId: ORDER, firstMessage: "Where is my order?", clientMessageId: id });
    expect(again.conversation.id).toBe(o.conversation.id);
    expect(again.message.id).toBe(o.message.id);
    expect(await prisma.db.message.count({ where: { senderId: custA, clientMessageId: id } })).toBe(1);

    expect(await code(ctl.start(B, { orderId: ORDER, firstMessage: "hi", clientMessageId: cmid() }))).toBe("NOT_FOUND"); // A's order
    expect(await code(ctl.start(A, { productId: randomUUID(), firstMessage: "hi", clientMessageId: cmid() }))).toBe("NOT_FOUND");
    expect(await code(ctl.start(A, { productId: PRODUCT, orderId: ORDER, firstMessage: "hi", clientMessageId: cmid() }))).toBe("INVALID_ARGUMENT");
    expect(await code(ctl.start(AG1, { firstMessage: "hi", clientMessageId: cmid() }))).toBe("PERMISSION_DENIED");
    expect(await code(ctl.start(A, { firstMessage: "   ", clientMessageId: cmid() }))).toBe("INVALID_ARGUMENT");
    expect(await code(ctl.start(A, { firstMessage: "x".repeat(2001), clientMessageId: cmid() }))).toBe("INVALID_ARGUMENT");
    expect(await code(ctl.start(A, { firstMessage: "hi", clientMessageId: "bad id!" }))).toBe("INVALID_ARGUMENT");
  });

  it("send: numbered in order; a replay (same client_message_id) returns the stored message and adds nothing; others' conversations are NOT_FOUND", async () => {
    const { conversation } = await ctl.start(A, { firstMessage: "one", clientMessageId: cmid() });
    const id = cmid();
    const m2 = await ctl.send(A, { conversationId: conversation.id, body: "two", clientMessageId: id });
    const m3 = await ctl.send(AG1, { conversationId: conversation.id, body: "three", clientMessageId: cmid() });
    expect([m2.message.seq, m3.message.seq]).toEqual([2, 3]);
    const replay = await ctl.send(A, { conversationId: conversation.id, body: "two (resent)", clientMessageId: id });
    expect(replay).toEqual({ message: m2.message, replay: true });
    const c = await prisma.db.conversation.findUniqueOrThrow({ where: { id: conversation.id } });
    expect(c.lastSeq).toBe(3); // no gap from the replay
    expect(c.assignedAgentId).toBe(agent1); // the first staff reply took the unassigned conversation, audited (F24)
    const took = await prisma.db.messagingAuditLog.findMany({ where: { entityId: conversation.id } });
    expect(took).toMatchObject([{ actorId: agent1, action: "conversation.assign", before: { assignedAgentId: null }, after: { assignedAgentId: agent1 } }]);
    expect(await prisma.db.message.count({ where: { conversationId: conversation.id } })).toBe(3);

    // now agent1's: a colleague may neither write nor type in it; an admin may write in any open conversation
    expect(await code(ctl.send(AG2, { conversationId: conversation.id, body: "mine now", clientMessageId: cmid() }))).toBe("PERMISSION_DENIED");
    const published = vi.spyOn(hub, "publish");
    await ctl.typing(AG2, { conversationId: conversation.id, userId: "", role: "" });
    expect(published).not.toHaveBeenCalled();
    await ctl.typing(ADM, { conversationId: conversation.id, userId: "", role: "" });
    expect(published).toHaveBeenCalledTimes(1);
    published.mockRestore();
    expect((await ctl.send(ADM, { conversationId: conversation.id, body: "admin here", clientMessageId: cmid() })).message.seq).toBe(4);
    expect((await prisma.db.conversation.findUniqueOrThrow({ where: { id: conversation.id } })).assignedAgentId).toBe(agent1); // admin's reply keeps the assignee
    expect(await prisma.db.messagingAuditLog.count({ where: { entityId: conversation.id } })).toBe(1); // and is not an assignment
    expect(await ctl.read(AG2, { conversationId: conversation.id, seq: 4, userId: "", role: "" })).toBe(0); // reading is allowed

    expect(await code(ctl.send(B, { conversationId: conversation.id, body: "hi", clientMessageId: cmid() }))).toBe("NOT_FOUND");
    expect(await code(ctl.send(INV, { conversationId: conversation.id, body: "hi", clientMessageId: cmid() }))).toBe("PERMISSION_DENIED");
    expect(await code(ctl.send(A, { conversationId: randomUUID(), body: "x", clientMessageId: id }))).toBe("FAILED_PRECONDITION"); // id used elsewhere
    expect(await code(ctl.getMessages({ ...B, conversationId: conversation.id, limit: 10 }))).toBe("NOT_FOUND");
    expect(await code(ctl.getConversation({ ...B, id: conversation.id }))).toBe("NOT_FOUND");

    expect(await code(ctl.send(A, { conversationId: conversation.id, body: "a\0b", clientMessageId: cmid() }))).toBe("INVALID_ARGUMENT"); // Postgres refuses NUL

    // concurrent identical sends (a replay racing the original): one stored, every one answered with it, and no seq gap
    // (clients resume from the highest contiguous seq)
    for (let round = 0; round < 3; round++) {
      const dup = cmid();
      const all = await Promise.all([0, 1, 2].map(() => ctl.send(A, { conversationId: conversation.id, body: "same", clientMessageId: dup })));
      expect(await prisma.db.message.count({ where: { senderId: custA, clientMessageId: dup } })).toBe(1);
      expect(new Set(all.map((r) => r.message.id)).size).toBe(1);
    }
    const end = await prisma.db.conversation.findUniqueOrThrow({ where: { id: conversation.id } });
    expect(end.lastSeq).toBe(await prisma.db.message.count({ where: { conversationId: conversation.id } }));
    expect((await ctl.getConversation({ ...A, id: conversation.id })).lastMessage?.seq).toBe(end.lastSeq);
  });

  it("history: latest page, before_seq for older, after_seq to resume; oldest first", async () => {
    const { conversation } = await ctl.start(A, { firstMessage: "m1", clientMessageId: cmid() });
    for (let i = 2; i <= 5; i++) await ctl.send(i % 2 ? A : AG1, { conversationId: conversation.id, body: `m${i}`, clientMessageId: cmid() });
    const q = { ...A, conversationId: conversation.id };
    const latest = await ctl.getMessages({ ...q, limit: 2 });
    expect([latest.items.map((m) => m.body), latest.hasMore]).toEqual([["m4", "m5"], true]);
    const older = await ctl.getMessages({ ...q, beforeSeq: 4, limit: 10 });
    expect([older.items.map((m) => m.seq), older.hasMore]).toEqual([[1, 2, 3], false]);
    const resume = await ctl.getMessages({ ...q, afterSeq: 2, limit: 2 });
    expect([resume.items.map((m) => m.seq), resume.hasMore]).toEqual([[3, 4], true]);
  });

  it("unread counts per participant via ConversationRead; read never goes backwards; the peer's read position", async () => {
    const { conversation } = await ctl.start(A, { firstMessage: "hello", clientMessageId: cmid() });
    const id = conversation.id;
    const unreadOf = async (who: Caller) => (await ctl.getConversation({ ...who, id })).unreadCount;
    expect(await unreadOf(AG1)).toBe(1);
    expect(await unreadOf(ADM)).toBe(1); // per staff member
    expect(await unreadOf(A)).toBe(0); // own messages never count
    await ctl.send(AG1, { conversationId: id, body: "hi, how can I help?", clientMessageId: cmid() });
    await ctl.send(AG1, { conversationId: id, body: "still there?", clientMessageId: cmid() });
    expect(await unreadOf(AG1)).toBe(0); // sending reads up to it
    expect(await unreadOf(A)).toBe(2);
    expect(await ctl.read(A, { conversationId: id, seq: 2, userId: "", role: "" })).toBe(1);
    const published = vi.spyOn(hub, "publish");
    expect(await ctl.read(A, { conversationId: id, seq: 1, userId: "", role: "" })).toBe(1); // not backwards
    expect(await ctl.read(A, { conversationId: id, seq: 2, userId: "", role: "" })).toBe(1);
    expect(published).not.toHaveBeenCalled(); // no move, no event
    published.mockRestore();
    expect(await ctl.read(A, { conversationId: id, seq: 999, userId: "", role: "" })).toBe(0); // capped at the last
    expect((await ctl.getConversation({ ...AG1, id })).peerReadSeq).toBe(3); // the customer read everything
    expect((await ctl.getConversation({ ...A, id })).peerReadSeq).toBe(3); // the agent's send read up to 3
    expect(await code(ctl.read(B, { conversationId: id, seq: 1, userId: "", role: "" }))).toBe("NOT_FOUND");
    const mine = await ctl.listConversations({ ...A, view: "", page: 1, pageSize: 50 });
    expect(mine.items.find((c) => c.id === id)).toMatchObject({ unreadCount: 0, lastMessage: { body: "still there?", seq: 3 } });
    expect(mine.items.every((c) => c.customerId === custA)).toBe(true);
  });

  it("assign and close: role rules re-checked here, compare-and-set, audited; staff views", async () => {
    const { conversation } = await ctl.start(A, { firstMessage: "help", clientMessageId: cmid() });
    const id = conversation.id;
    const view = async (who: Caller, v: string) => (await ctl.listConversations({ ...who, view: v, customerId: custA, page: 1, pageSize: 50 })).items.map((c) => c.id);

    expect(await view(AG1, "unassigned")).toContain(id);
    expect(await code(ctl.assignConversation({ ...A, conversationId: id, agentId: custA }))).toBe("PERMISSION_DENIED");
    expect(await code(ctl.assignConversation({ ...INV, conversationId: id, agentId: invMgr }))).toBe("PERMISSION_DENIED");
    expect(await code(ctl.assignConversation({ ...ADM, conversationId: id, agentId: invMgr }))).toBe("INVALID_ARGUMENT"); // not chat staff
    expect(await code(ctl.assignConversation({ ...ADM, conversationId: id, agentId: retired }))).toBe("INVALID_ARGUMENT"); // inactive
    expect(await code(ctl.assignConversation({ ...ADM, conversationId: id, agentId: randomUUID() }))).toBe("INVALID_ARGUMENT"); // unknown
    expect(await code(ctl.assignConversation({ ...ADM, conversationId: randomUUID(), agentId: admin }))).toBe("NOT_FOUND");

    // two agents take it at once: one wins
    const race = await Promise.allSettled([ctl.assignConversation({ ...AG1, conversationId: id, agentId: agent1 }), ctl2.assignConversation({ ...AG2, conversationId: id, agentId: agent2 })]);
    expect(race.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const owner = (await prisma.db.conversation.findUniqueOrThrow({ where: { id } })).assignedAgentId!;
    const [winner, loser] = owner === agent1 ? [AG1, AG2] : [AG2, AG1];
    expect(await view(winner, "mine")).toContain(id);
    expect(await view(winner, "unassigned")).not.toContain(id);

    expect(await code(ctl.assignConversation({ ...loser, conversationId: id, agentId: loser.userId }))).toBe("PERMISSION_DENIED"); // a colleague's
    expect(await code(ctl.closeConversation({ ...loser, id }))).toBe("PERMISSION_DENIED");
    const handed = await ctl.assignConversation({ ...winner, conversationId: id, agentId: admin }); // hand over own
    expect(handed.assignedAgentId).toBe(admin);
    expect((await ctl.assignConversation({ ...ADM, conversationId: id, agentId: loser.userId })).assignedAgentId).toBe(loser.userId); // admin: any

    const closed = await ctl.closeConversation({ ...loser, id });
    expect(closed.status).toBe("CLOSED");
    expect((await ctl.closeConversation({ ...ADM, id })).status).toBe("CLOSED"); // no-op
    expect(await view(ADM, "closed")).toContain(id);
    expect(await view(ADM, "open")).not.toContain(id);
    expect(await code(ctl.send(AG1, { conversationId: id, body: "x", clientMessageId: cmid() }))).toBe("FAILED_PRECONDITION");
    const published = vi.spyOn(hub, "publish");
    await ctl.typing(ADM, { conversationId: id, userId: "", role: "" });
    expect(published).not.toHaveBeenCalled(); // staff do not type in a closed conversation
    published.mockRestore();
    expect(await code(ctl.assignConversation({ ...ADM, conversationId: id, agentId: admin }))).toBe("FAILED_PRECONDITION");
    await ctl.send(A, { conversationId: id, body: "one more thing", clientMessageId: cmid() }); // the customer reopens it
    expect((await ctl.getConversation({ ...ADM, id })).status).toBe("OPEN");

    const audit = await prisma.db.messagingAuditLog.findMany({ where: { entityId: id }, orderBy: { createdAt: "asc" } });
    expect(audit.map((a) => a.action)).toEqual(["conversation.assign", "conversation.assign", "conversation.assign", "conversation.close"]);
    expect(audit[3]).toMatchObject({ actorId: loser.userId, entity: "Conversation", before: { status: "OPEN" }, after: { status: "CLOSED" } });
  });

  it("stream: hello then ready; acks; the customer's events reach their own streams and every staff stream, across replicas; typing once per 3 s, not echoed", async () => {
    const cust = stream(ctl, A);
    const other = stream(ctl, B);
    const agentOnReplica2 = stream(ctl2, AG1);
    const before = hub.size;
    for (const s of [cust, other, agentOnReplica2]) s.hello();
    await vi.waitFor(() => expect([cust, other, agentOnReplica2].every((s) => s.got[0]?.ready)).toBe(true), { timeout: 10_000 });

    const started = await cust.ask({ start: { firstMessage: "Bonjour", clientMessageId: cmid() } });
    expect(started.errorCode).toBe("");
    const convId = started.conversation!.id;
    await vi.waitFor(() => expect(agentOnReplica2.messages().map((m) => m.body)).toContain("Bonjour"), { timeout: 5_000 });
    expect(agentOnReplica2.got.some((g) => g.conversationUpdated?.id === convId)).toBe(true);

    const reply = await agentOnReplica2.ask({ send: { conversationId: convId, body: "Bonjour, je regarde", clientMessageId: cmid() } });
    expect(reply.message!.seq).toBe(2);
    await vi.waitFor(() => expect(cust.messages().map((m) => m.seq)).toEqual([1, 2]), { timeout: 5_000 });

    cust.raw({ typing: { conversationId: convId, userId: "", role: "" } });
    cust.raw({ typing: { conversationId: convId, userId: "", role: "" } }); // within 3 s: dropped
    await vi.waitFor(() => expect(agentOnReplica2.got.filter((g) => g.typing).length).toBe(1), { timeout: 5_000 });
    expect(agentOnReplica2.got.find((g) => g.typing)!.typing).toMatchObject({ conversationId: convId, userId: custA, role: "CUSTOMER" });

    const read = await cust.ask({ read: { conversationId: convId, seq: 2, userId: "", role: "" } });
    expect(read.unread).toBe(0);
    await vi.waitFor(() => expect(agentOnReplica2.got.some((g) => g.read?.userId === custA && g.read.seq === 2)).toBe(true), { timeout: 5_000 });

    expect((await cust.ask({ send: { conversationId: randomUUID(), body: "x", clientMessageId: cmid() } })).errorCode).toBe("NOT_FOUND");
    expect((await cust.ask({ send: { conversationId: convId, body: "", clientMessageId: cmid() } })).errorCode).toBe("INVALID_ARGUMENT");
    expect((await cust.ask({ userId: custB, send: { conversationId: convId, body: "spoof", clientMessageId: cmid() } })).errorCode).toBe("PERMISSION_DENIED");

    await new Promise((r) => setTimeout(r, 300));
    expect(other.got.filter((g) => !g.ready)).toEqual([]); // another customer gets nothing of A's
    expect(cust.got.some((g) => g.typing)).toBe(false); // own typing not echoed
    expect(await hub.online([custA, custB, randomUUID()])).toEqual(new Set([custA, custB]));

    // closing the input (the gateway's socket went away) ends the stream and unregisters it
    for (const s of [cust, other]) s.input.complete();
    agentOnReplica2.sub.unsubscribe(); // or the gateway cancels the call
    await vi.waitFor(() => expect(cust.ended() && other.ended()).toBe(true));
    expect(hub.size).toBe(before);
    expect(hub2.size).toBe(0);
  });

  it("stream: events before hello are refused; an INVENTORY_MANAGER hello ends the stream", async () => {
    const early = stream(ctl, A);
    expect((await early.ask({ send: { conversationId: randomUUID(), body: "x", clientMessageId: cmid() } })).errorCode).toBe("FAILED_PRECONDITION");
    early.input.complete();
    const inv = stream(ctl, INV);
    inv.hello();
    await vi.waitFor(() => expect(inv.ended()).toBe(true));
    expect(inv.got).toEqual([]);
  });

  it("GetConversation shows staff the customer's presence", async () => {
    const { conversation } = await ctl.start(A, { firstMessage: "presence?", clientMessageId: cmid() });
    hub.touch(custA);
    await vi.waitFor(async () => expect((await ctl.getConversation({ ...ADM, id: conversation.id })).customerOnline).toBe(true));
    expect((await ctl.getConversation({ ...A, id: conversation.id })).customerOnline).toBe(false); // staff views only
  });
});
