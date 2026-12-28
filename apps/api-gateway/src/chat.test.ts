import { status } from "@grpc/grpc-js";
import { type INestApplication, Module } from "@nestjs/common";
import { APP_FILTER, APP_GUARD, NestFactory } from "@nestjs/core";
import { ThrottlerStorage } from "@nestjs/throttler";
import { ACCESS_COOKIE, CSRF_HEADER } from "@repo/contracts";
import type { chat } from "@repo/proto";
import { SignJWT } from "jose";
import { Observable, of, type Subscriber, throwError } from "rxjs";
import { io, type Socket } from "socket.io-client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { AuthGuard } from "./auth.guard";
import { ChatSockets, MyConversationsController, SupportInboxController } from "./chat";
import { GrpcExceptionFilter } from "./grpc-exception.filter";

const SECRET = "test-only-secret-at-least-32-characters-long";
process.env.JWT_ACCESS_SECRET = SECRET;
process.env.CORS_ORIGIN = "http://shop.test";

const CONV = "019b2a4e-0000-7000-8000-000000000001";
const OTHER = "019b2a4e-0000-7000-8000-000000000002";
const message = (over: Partial<chat.Message> = {}): chat.Message => ({
  id: "m1",
  conversationId: CONV,
  seq: 1,
  senderId: "cust-1",
  senderRole: "CUSTOMER",
  body: "hello",
  clientMessageId: "cmid-0001",
  createdAt: "2026-12-17T10:00:00.000Z",
  ...over,
});
const conversation = (over: Partial<chat.Conversation> = {}): chat.Conversation => ({
  id: CONV,
  customerId: "cust-1",
  customerName: "Awa",
  productId: "p1",
  contextJson: '{"kind":"product","productId":"p1","slug":"s","title":"T","priceXaf":5000}',
  status: "OPEN",
  lastSeq: 1,
  lastMessageAt: "2026-12-17T10:00:00.000Z",
  createdAt: "2026-12-17T10:00:00.000Z",
  unreadCount: 2,
  peerReadSeq: 0,
  customerOnline: true,
  ...over,
});

/** Fake messaging-service: records each stream's events; hello -> ready; requests are answered with an Ack. */
interface FakeStream {
  events: chat.ClientEvent[];
  out: Subscriber<chat.ServerEvent>;
  closed: boolean;
}
const streams: FakeStream[] = [];
const ack = (e: chat.ClientEvent, a: Partial<chat.Ack>): chat.ServerEvent => ({ ack: { requestId: e.requestId, errorCode: "", errorMessage: "", unread: 0, ...a } });
const svc = {
  connect: vi.fn(
    (input: Observable<chat.ClientEvent>) =>
      new Observable<chat.ServerEvent>((out) => {
        const st: FakeStream = { events: [], out, closed: false };
        streams.push(st);
        const sub = input.subscribe({
          next: (e) => {
            st.events.push(e);
            if (e.hello) out.next({ ready: {} });
            if (e.send) out.next(e.send.body === "boom" ? ack(e, { errorCode: "NOT_FOUND", errorMessage: "Conversation not found" }) : ack(e, { message: message({ body: e.send.body }) }));
            if (e.start) out.next(ack(e, { conversation: conversation(), message: message() }));
            if (e.read) out.next(ack(e, { unread: 3 }));
          },
          complete: () => {
            st.closed = true;
            out.complete();
          },
        });
        return () => {
          st.closed = true;
          sub.unsubscribe();
        };
      }),
  ),
  listConversations: vi.fn((_r: chat.ListConversationsRequest) => of({ items: [conversation({ lastMessage: message() })], total: 1 })),
  getConversation: vi.fn((r: chat.ConversationRef) => (r.id === OTHER ? throwError(() => ({ code: status.NOT_FOUND, details: "Conversation not found" })) : of(conversation()))),
  getMessages: vi.fn((_r: chat.GetMessagesRequest) => of({ items: [message()], hasMore: false })),
  assignConversation: vi.fn((r: chat.AssignRequest) => of(conversation({ assignedAgentId: r.agentId }))),
  closeConversation: vi.fn((_r: chat.ConversationRef) => of(conversation({ status: "CLOSED" }))),
};
const orders = { listOrders: vi.fn(() => of({ items: [{ id: "o1", number: "CMD-1", status: "PAID", totalXaf: 9000, createdAt: "2026-12-01T00:00:00.000Z", items: [{ quantity: 2 }, { quantity: 1 }] }], total: 1 })) };
const users = {
  listStaff: vi.fn(() =>
    of({
      items: [
        { id: "a1", fullName: "Agent", role: "SUPPORT_AGENT", isActive: true, phone: "+237600000000", email: "a@x.cm" },
        { id: "a2", fullName: "Off", role: "SUPPORT_AGENT", isActive: false },
        { id: "i1", fullName: "Stock", role: "INVENTORY_MANAGER", isActive: true },
        { id: "ad", fullName: "Boss", role: "ADMIN", isActive: true },
      ],
    }),
  ),
};
/** Fixed window per key, like RedisThrottlerStorage. */
const hits = new Map<string, number>();
const limits = {
  increment: vi.fn(async (key: string, _ttl: number, limit: number) => {
    const n = (hits.get(key) ?? 0) + 1;
    hits.set(key, n);
    return { totalHits: n, timeToExpire: 10, isBlocked: n > limit, timeToBlockExpire: 0 };
  }),
};

@Module({
  controllers: [MyConversationsController, SupportInboxController],
  providers: [
    { provide: "chat", useValue: { getService: () => svc } },
    { provide: "order", useValue: { getService: () => orders } },
    { provide: "auth", useValue: { getService: () => users } },
    { provide: ThrottlerStorage, useValue: limits },
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_FILTER, useClass: GrpcExceptionFilter },
    ChatSockets,
  ],
})
class TestModule {}

const token = (sub: string, role: string) =>
  new SignJWT({ role }).setProtectedHeader({ alg: "HS256" }).setSubject(sub).setExpirationTime("15m").sign(new TextEncoder().encode(SECRET));

let app: INestApplication;
let base = "";
const sockets: Socket[] = [];
const connect = async (jwt?: string, origin = "http://shop.test") => {
  const s = io(`${base}/chat`, { transports: ["websocket"], reconnection: false, forceNew: true, extraHeaders: { origin, ...(jwt && { cookie: `${ACCESS_COOKIE}=${jwt}` }) } });
  sockets.push(s);
  const ready = new Promise<void>((r) => s.once("ready", () => r()));
  const error = await new Promise<string | undefined>((resolve) => {
    s.on("connect", () => resolve(undefined));
    s.on("connect_error", (e) => resolve(e.message));
  });
  return { s, error, ready };
};
const next = <T = unknown>(s: Socket, event: string) => new Promise<T>((r) => s.once(event, r));
const streamOf = (userId: string) => streams.filter((st) => st.events[0]?.userId === userId).at(-1)!;

beforeAll(async () => {
  app = await NestFactory.create(TestModule, { logger: false });
  app.setGlobalPrefix("api");
  await app.listen(0, "127.0.0.1");
  base = (await app.getUrl()).replace("[::1]", "127.0.0.1");
});

afterAll(async () => {
  for (const s of sockets) s.close();
  await app.close();
});

describe("Socket.IO /chat", () => {
  it("handshake: our origin, a valid cookie, and a customer or chat staff role (no INVENTORY_MANAGER)", async () => {
    expect((await connect()).error).toBe("UNAUTHENTICATED");
    expect((await connect(await token("c", "CUSTOMER"), "http://evil.test")).error).toBe("FORBIDDEN_ORIGIN");
    expect((await connect(await token("i", "INVENTORY_MANAGER"))).error).toBe("PERMISSION_DENIED");
    for (const role of ["CUSTOMER", "SUPPORT_AGENT", "ADMIN"]) expect((await connect(await token(`ok-${role}`, role))).error).toBeUndefined();
  });

  it("one stream per socket, opened with the token's identity, 'ready' relayed; closed when the socket disconnects", async () => {
    const before = svc.connect.mock.calls.length;
    const a = await connect(await token("cust-1", "CUSTOMER"));
    const b = await connect(await token("cust-1", "CUSTOMER")); // a second tab: its own stream
    await Promise.all([a.ready, b.ready]);
    expect(svc.connect.mock.calls.length).toBe(before + 2);
    const st = streamOf("cust-1");
    expect(st.events[0]).toEqual({ userId: "cust-1", role: "CUSTOMER", requestId: "", hello: {} });
    b.s.close();
    await vi.waitFor(() => expect(st.closed).toBe(true));
    a.s.close();
  });

  it("sends: validated here, stamped with the token's user (never the client's), answered through the ack", async () => {
    const { s, ready } = await connect(await token("cust-2", "CUSTOMER"));
    await ready;
    const st = streamOf("cust-2");
    const ok = await s.emitWithAck("message.send", { conversationId: CONV, body: "  bonjour  ", clientMessageId: "cmid-0002" });
    expect(ok).toEqual({ ok: true, message: { ...message(), body: "bonjour" } });
    expect(st.events.at(-1)).toMatchObject({ userId: "cust-2", role: "CUSTOMER", send: { conversationId: CONV, body: "bonjour", clientMessageId: "cmid-0002" } });

    const count = st.events.length;
    const spoof = await s.emitWithAck("message.send", { conversationId: CONV, body: "x", clientMessageId: "cmid-0003", userId: "someone-else" });
    expect(spoof).toMatchObject({ ok: false, error: { code: "INVALID_ARGUMENT" } });
    expect((await s.emitWithAck("message.send", { conversationId: CONV, body: "x".repeat(2001), clientMessageId: "cmid-0004" })).error.code).toBe("INVALID_ARGUMENT");
    expect((await s.emitWithAck("conversation.start", { productId: CONV, orderId: CONV, body: "x", clientMessageId: "cmid-0005" })).error.code).toBe("INVALID_ARGUMENT");
    expect(st.events.length).toBe(count); // nothing invalid reached the service

    expect(await s.emitWithAck("message.send", { conversationId: CONV, body: "boom", clientMessageId: "cmid-0006" })).toEqual({ ok: false, error: { code: "NOT_FOUND", message: "Conversation not found" } });
    const started = await s.emitWithAck("conversation.start", { productId: CONV, body: "about this book", clientMessageId: "cmid-0007" });
    expect(started.ok).toBe(true);
    expect(started.conversation).toMatchObject({ id: CONV, context: { kind: "product", title: "T" }, unread: 2 });
    expect(started.conversation.customerOnline).toBeUndefined(); // staff-only field
    expect(st.events.at(-1)!.start).toMatchObject({ productId: CONV, firstMessage: "about this book", clientMessageId: "cmid-0007" });
    expect(await s.emitWithAck("read", { conversationId: CONV, seq: 4 })).toEqual({ ok: true, unread: 3 });
    s.emit("typing", { conversationId: CONV });
    await vi.waitFor(() => expect(st.events.at(-1)!.typing).toMatchObject({ conversationId: CONV }));
    s.close();
  });

  it("relays the stream's events to the socket", async () => {
    const { s, ready } = await connect(await token("agent-1", "SUPPORT_AGENT"));
    await ready;
    const st = streamOf("agent-1");
    const got = [next(s, "message"), next(s, "conversation"), next(s, "typing"), next(s, "read")];
    st.out.next({ message: message({ seq: 7 }) });
    st.out.next({ conversationUpdated: conversation() });
    st.out.next({ typing: { conversationId: CONV, userId: "cust-1", role: "CUSTOMER" } });
    st.out.next({ read: { conversationId: CONV, seq: 7, userId: "cust-1", role: "CUSTOMER" } });
    const [m, c, t, r] = await Promise.all(got);
    expect(m).toMatchObject({ seq: 7, body: "hello" });
    expect(c).toMatchObject({ id: CONV, customerOnline: true, status: "OPEN" });
    expect(t).toEqual({ conversationId: CONV, userId: "cust-1", role: "CUSTOMER" });
    expect(r).toEqual({ conversationId: CONV, seq: 7, userId: "cust-1", role: "CUSTOMER" });
    s.close();
  });

  it("when the stream fails: waiting acks get UNAVAILABLE, the socket gets 'unavailable', a new stream opens and 'ready' comes again", async () => {
    const { s, ready } = await connect(await token("cust-3", "CUSTOMER"));
    await ready;
    const first = streamOf("cust-3");
    const calls = svc.connect.mock.calls.length;
    first.out.next = () => undefined; // the service accepts but never answers
    const waiting = s.emitWithAck("message.send", { conversationId: CONV, body: "lost?", clientMessageId: "cmid-0008" });
    await vi.waitFor(() => expect(first.events.at(-1)!.send).toBeDefined());
    const unavailable = next(s, "unavailable");
    const readyAgain = next(s, "ready");
    first.out.error({ code: status.UNAVAILABLE, details: "messaging-service restarted" });
    expect(await waiting).toMatchObject({ ok: false, error: { code: "UNAVAILABLE" } });
    await unavailable;
    await readyAgain;
    expect(svc.connect.mock.calls.length).toBe(calls + 1);
    expect(await s.emitWithAck("message.send", { conversationId: CONV, body: "again", clientMessageId: "cmid-0008" })).toMatchObject({ ok: true });
    s.close();
  });

  it("rate limit: sends per user per window (Redis counter); reads have their own, larger bucket", async () => {
    const { s, ready } = await connect(await token("cust-4", "CUSTOMER"));
    await ready;
    const results = [];
    for (let i = 0; i < 21; i++) results.push(await s.emitWithAck("message.send", { conversationId: CONV, body: `m${i}`, clientMessageId: `cmid-r${i}xx` }));
    expect(results.slice(0, 20).every((r) => r.ok)).toBe(true);
    expect(results[20]).toMatchObject({ ok: false, error: { code: "RATE_LIMITED" } });
    expect(limits.increment).toHaveBeenLastCalledWith("cust-4", 10_000, 20, 0, "chat-send");
    expect((await s.emitWithAck("read", { conversationId: CONV, seq: 1 })).ok).toBe(true);
    expect(limits.increment).toHaveBeenLastCalledWith("cust-4", 10_000, 60, 0, "chat-signal");
    s.close();
  });

  it("starting a conversation has its own lower limit (3 a minute), apart from sends; typing over the signal limit is dropped", async () => {
    const { s, ready } = await connect(await token("cust-5", "CUSTOMER"));
    await ready;
    const start = (i: number) => s.emitWithAck("conversation.start", { productId: OTHER, body: "hi", clientMessageId: `cmid-s${i}xx` });
    const results = [await start(1), await start(2), await start(3), await start(4)];
    expect(results.slice(0, 3).every((r) => r.ok)).toBe(true);
    expect(results[3]).toMatchObject({ ok: false, error: { code: "RATE_LIMITED" } });
    expect(limits.increment).toHaveBeenLastCalledWith("cust-5", 60_000, 3, 0, "chat-start");
    expect((await s.emitWithAck("message.send", { conversationId: CONV, body: "still", clientMessageId: "cmid-s5xx" })).ok).toBe(true);

    hits.set("cust-5", 60); // the signal bucket is full (the fake keys by user only)
    const st = streamOf("cust-5");
    const before = st.events.length;
    s.emit("typing", { conversationId: CONV });
    await new Promise((r) => setTimeout(r, 100));
    expect(st.events.length).toBe(before);
    s.close();
  });

  it("at most 10 /chat sockets per user: the 11th handshake is refused, a slot frees on disconnect", async () => {
    const jwt = await token("cust-6", "CUSTOMER");
    const open = [];
    for (let i = 0; i < 10; i++) open.push(await connect(jwt));
    expect(open.every((c) => c.error === undefined)).toBe(true);
    expect((await connect(jwt)).error).toBe("TOO_MANY_CONNECTIONS");
    open[0].s.close();
    await vi.waitFor(async () => expect((await connect(jwt)).error).toBeUndefined());
    for (const c of open) c.s.close();
  });

  it("a slot taken by a socket that never finished connecting is released when its connection closes", async () => {
    const gw = app.get(ChatSockets);
    const id = "cust-7";
    const held = new Map<string, () => void>();
    const fakeSocket = {
      data: { user: { id, role: "CUSTOMER" } },
      once: (ev: string, fn: () => void) => held.set(`socket:${ev}`, fn),
      conn: { readyState: "open", once: (ev: string, fn: () => void) => held.set(`conn:${ev}`, fn), off: (ev: string) => held.delete(`conn:${ev}`) },
    };
    let passed = false;
    gw.capSockets(fakeSocket, (e) => (passed = !e));
    expect(passed).toBe(true);
    expect(gw.socketCount(id)).toBe(1);
    const close = held.get("conn:close")!;
    close(); // the connection dropped before "connect": no "disconnect" ever comes
    held.get("socket:disconnect")!(); // and a late one does not release twice
    expect(gw.socketCount(id)).toBe(0);

    // A disconnect releases the slot and drops its connection listener (no pile-up over one long-lived connection).
    gw.capSockets(fakeSocket, () => undefined);
    held.get("socket:disconnect")!();
    expect(held.has("conn:close")).toBe(false);
    expect(gw.socketCount(id)).toBe(0);

    // The connection closed while auth ran (its "close" already fired): no slot is taken, Socket.IO drops the socket.
    held.clear();
    gw.capSockets({ ...fakeSocket, conn: { ...fakeSocket.conn, readyState: "closed" } }, (e) => (passed = !e));
    expect(passed).toBe(true);
    expect(gw.socketCount(id)).toBe(0);
    expect(held.size).toBe(0);
  });
});

describe("chat REST", () => {
  const call = async (path: string, init: { method?: string; jwt?: string; body?: unknown; csrf?: boolean } = {}) => {
    const res = await fetch(`${base}/api${path}`, {
      method: init.method ?? "GET",
      headers: { "content-type": "application/json", ...(init.csrf !== false && { [CSRF_HEADER]: "1" }), ...(init.jwt && { cookie: `${ACCESS_COOKIE}=${init.jwt}` }) },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
    return { status: res.status, body: (await res.json()) as Record<string, unknown>, cache: res.headers.get("cache-control") };
  };

  it("/me/conversations: customers only, always the token's user; someone else's is a 404", async () => {
    expect((await call("/me/conversations")).status).toBe(401);
    expect((await call("/me/conversations", { jwt: await token("a", "ADMIN") })).status).toBe(403);
    const jwt = await token("cust-1", "CUSTOMER");
    const list = await call("/me/conversations?page=2&pageSize=5&userId=other", { jwt });
    expect(list.status).toBe(200);
    expect(list.cache).toBe("no-store");
    expect(svc.listConversations).toHaveBeenLastCalledWith({ userId: "cust-1", role: "CUSTOMER", view: "all", page: 2, pageSize: 5 });
    expect(list.body).toMatchObject({ total: 1, page: 2, pageSize: 5, items: [{ id: CONV, unread: 2, lastMessage: { seq: 1 } }] });
    expect((list.body.items as object[])[0]).not.toHaveProperty("customerOnline");
    expect((await call(`/me/conversations/${OTHER}`, { jwt })).status).toBe(404);
    expect((await call("/me/conversations/not-a-uuid", { jwt })).status).toBe(400);
    const msgs = await call(`/me/conversations/${CONV}/messages?afterSeq=3&limit=10`, { jwt });
    expect(msgs.body).toEqual({ items: [message()], hasMore: false });
    expect(svc.getMessages).toHaveBeenLastCalledWith({ userId: "cust-1", role: "CUSTOMER", conversationId: CONV, afterSeq: 3, limit: 10 });
    expect((await call(`/me/conversations/${CONV}/messages?afterSeq=3&beforeSeq=9`, { jwt })).status).toBe(400);
  });

  it("/admin/conversations: ADMIN and SUPPORT_AGENT only; views; detail with recent orders; assign/close with CSRF; agents list", async () => {
    expect((await call("/admin/conversations", { jwt: await token("c", "CUSTOMER") })).status).toBe(403);
    expect((await call("/admin/conversations", { jwt: await token("i", "INVENTORY_MANAGER") })).status).toBe(403);
    const jwt = await token("agent-1", "SUPPORT_AGENT");
    expect((await call("/admin/conversations?view=mine", { jwt })).body.items).toMatchObject([{ customerOnline: true }]);
    expect(svc.listConversations).toHaveBeenLastCalledWith({ userId: "agent-1", role: "SUPPORT_AGENT", view: "mine", customerId: undefined, page: 1, pageSize: 20 });
    expect((await call("/admin/conversations?view=everything", { jwt })).status).toBe(400);

    const detail = await call(`/admin/conversations/${CONV}`, { jwt });
    expect(detail.body).toMatchObject({ conversation: { id: CONV }, recentOrders: [{ id: "o1", number: "CMD-1", itemCount: 3, totalXaf: 9000 }] });
    expect(orders.listOrders).toHaveBeenLastCalledWith({ userId: "cust-1", page: 1, pageSize: 5 });

    const agentId = "019b2a4e-0000-7000-8000-0000000000aa";
    expect((await call(`/admin/conversations/${CONV}/assign`, { method: "POST", jwt, body: { agentId }, csrf: false })).status).toBe(403);
    expect((await call(`/admin/conversations/${CONV}/assign`, { method: "POST", jwt, body: { agentId: "x" } })).status).toBe(400);
    const assigned = await call(`/admin/conversations/${CONV}/assign`, { method: "POST", jwt, body: { agentId } });
    expect([assigned.status, assigned.body.assignedAgentId]).toEqual([200, agentId]);
    expect(svc.assignConversation).toHaveBeenLastCalledWith({ userId: "agent-1", role: "SUPPORT_AGENT", conversationId: CONV, agentId });
    const closed = await call(`/admin/conversations/${CONV}/close`, { method: "POST", jwt });
    expect([closed.status, closed.body.status]).toEqual([200, "CLOSED"]);

    const agents = await call("/admin/chat/agents", { jwt });
    expect(agents.body).toEqual([
      { id: "a1", fullName: "Agent", role: "SUPPORT_AGENT" },
      { id: "ad", fullName: "Boss", role: "ADMIN" },
    ]);
  });
});
