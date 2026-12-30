// Live chat at the gateway (S5, F14, R6): Socket.IO namespace /chat, one messaging-service Connect stream per socket,
// and the REST reads/staff operations. Identity always comes from the verified access cookie; the client never sends it.
import { Body, Controller, Get, Header, HttpCode, Inject, Logger, type OnModuleInit, Param, Post, Query } from "@nestjs/common";
import type { ClientGrpc } from "@nestjs/microservices";
import { InjectThrottlerStorage, type ThrottlerStorage } from "@nestjs/throttler";
import { type OnGatewayConnection, type OnGatewayInit, WebSocketGateway } from "@nestjs/websockets";
import {
  assignConversationSchema,
  CHAT_CLIENT_EVENTS,
  CHAT_NAMESPACE,
  CHAT_SEND_LIMIT,
  CHAT_SERVER_EVENTS,
  CHAT_STAFF_ROLES,
  type ChatAck,
  type ChatContext,
  type ChatConversationDetail,
  type ChatConversationPage,
  type ChatConversationView,
  type ChatErrorCode,
  type ChatMessagePage,
  type ChatMessageView,
  chatMessagesQuerySchema,
  chatReadSchema,
  chatSendSchema,
  chatStartSchema,
  chatTypingSchema,
  isChatStaff,
  listConversationsQuerySchema,
  listMyConversationsQuerySchema,
  type Role,
  z,
} from "@repo/contracts";
import { auth, chat, order } from "@repo/proto";
import { firstValueFrom, Subject, type Subscription } from "rxjs";
import type { Namespace, Socket } from "socket.io";
import { type AuthedUser, CurrentUser, Roles } from "./auth.guard";
import { allowedOrigins, socketAuth } from "./realtime";
import { ZodPipe } from "./zod.pipe";

// ───────────── views (proto -> the JSON the web app gets) ─────────────

export const messageView = (m: chat.Message): ChatMessageView => ({
  id: m.id,
  conversationId: m.conversationId,
  seq: m.seq,
  senderId: m.senderId,
  senderRole: m.senderRole as Role,
  body: m.body,
  clientMessageId: m.clientMessageId,
  createdAt: m.createdAt,
});

export const conversationView = (c: chat.Conversation, staff: boolean): ChatConversationView => ({
  id: c.id,
  customerId: c.customerId,
  customerName: c.customerName,
  productId: c.productId,
  orderId: c.orderId,
  context: c.contextJson ? (JSON.parse(c.contextJson) as ChatContext) : undefined,
  assignedAgentId: c.assignedAgentId,
  status: c.status as ChatConversationView["status"],
  lastSeq: c.lastSeq,
  lastMessageAt: c.lastMessageAt,
  createdAt: c.createdAt,
  unread: c.unreadCount,
  peerReadSeq: c.peerReadSeq,
  ...(staff && { customerOnline: c.customerOnline }),
  lastMessage: c.lastMessage && messageView(c.lastMessage),
});

// ───────────── Socket.IO /chat ─────────────

const ACK_TIMEOUT_MS = 15_000;
/** A failed stream is reopened after 1 s, then 2, 4 ... 30 s while it keeps failing (messaging-service down). */
const REOPEN_MS = 1_000;
const REOPEN_MAX_MS = 30_000;
/** Each /chat socket holds a gRPC stream and a presence timer: at most this many per user (tabs, devices) per gateway instance. */
export const CHAT_SOCKETS_PER_USER = 10;
/**
 * Per-user limits (Redis, all gateway instances). Sends: CHAT_SEND_LIMIT (shared with the client). Starting a
 * conversation has its own, lower limit (it opens a new inbox entry for the agents). Read receipts and typing share a
 * generous one; a typing event over it is dropped without a word.
 */
export const CHAT_START_LIMIT = { limit: 3, windowMs: 60_000 } as const;
export const CHAT_SIGNAL_LIMIT = { limit: 60, windowMs: 10_000 } as const;
type Limit = { name: string; limit: number; windowMs: number };
const SEND: Limit = { name: "chat-send", ...CHAT_SEND_LIMIT };
const START: Limit = { name: "chat-start", ...CHAT_START_LIMIT };
const SIGNAL: Limit = { name: "chat-signal", ...CHAT_SIGNAL_LIMIT };
const fail = (code: ChatErrorCode, message: string, issues?: { path: PropertyKey[]; message: string }[]): ChatAck => ({
  ok: false,
  error: { code, message, ...(issues && { issues: issues.map((i) => ({ path: i.path as (string | number)[], message: i.message })) }) },
});

/** One socket's stream and its requests waiting for an Ack. */
interface Session {
  input?: Subject<chat.ClientEvent>;
  sub?: Subscription;
  pending: Map<string, (a: chat.Ack) => void>;
  next: number;
  timer?: NodeJS.Timeout;
  closed: boolean;
  /** Wait before the next reopen. */
  delay: number;
}

/**
 * /chat (customers and chat staff). Each socket gets its own Connect stream, opened on connect (`hello` stamped with the
 * token's user and role) and closed on disconnect. Client events (validated here, sends rate-limited per user in Redis)
 * become stream events with a request id; the Ack comes back on the stream and answers the Socket.IO ack callback. If
 * the stream fails (messaging-service restarted), waiting acks get UNAVAILABLE, the socket gets "unavailable" and the
 * stream is reopened with backoff (1 s doubling to 30 s); the service's "ready" then tells the client to re-sync.
 */
@WebSocketGateway({ namespace: CHAT_NAMESPACE, cors: { origin: allowedOrigins(), credentials: true }, serveClient: false })
export class ChatSockets implements OnGatewayInit, OnGatewayConnection, OnModuleInit {
  private readonly log = new Logger(ChatSockets.name);
  private svc!: chat.ChatServiceClient;
  nsp?: Namespace;
  private readonly sockets = new Map<string, number>();

  constructor(
    @Inject("chat") private readonly client: ClientGrpc,
    @InjectThrottlerStorage() private readonly limits: ThrottlerStorage,
  ) {}

  onModuleInit() {
    this.svc = this.client.getService<chat.ChatServiceClient>(chat.CHAT_SERVICE_NAME);
  }

  afterInit(nsp: Namespace) {
    this.nsp = nsp;
    nsp.use(socketAuth(["CUSTOMER", ...CHAT_STAFF_ROLES]));
    // After auth: refused with connect_error TOO_MANY_CONNECTIONS. Refused here rather than disconnected in
    // handleConnection: the web client treats a server disconnect as an expired session and reconnects at once (a loop),
    // while it does not retry a refused handshake.
    nsp.use((socket, next) => this.capSockets(socket, next));
  }

  /** Takes one of the user's CHAT_SOCKETS_PER_USER slots for this socket, or refuses the handshake. */
  capSockets(
    socket: {
      data: { user?: unknown };
      once(ev: "disconnect", fn: () => void): unknown;
      conn: { readyState: string; once(ev: "close", fn: () => void): unknown; off(ev: "close", fn: () => void): unknown };
    },
    next: (err?: Error) => void,
  ) {
    // The connection closed while the (async) auth check ran: its "close" already fired, and Socket.IO drops this
    // socket after the middlewares. Taking a slot here would leak it for good.
    if (socket.conn.readyState !== "open") return next();
    const id = (socket.data.user as AuthedUser).id;
    const n = this.sockets.get(id) ?? 0;
    if (n >= CHAT_SOCKETS_PER_USER) return next(Object.assign(new Error("TOO_MANY_CONNECTIONS"), { data: { code: "TOO_MANY_CONNECTIONS" } }));
    this.sockets.set(id, n + 1);
    // Released once: on the socket's disconnect, or when the underlying connection closes (a socket that passed this
    // middleware but never finished connecting fires no "disconnect"; its connection always closes). The connection
    // listener goes with the slot: /chat reconnects over one long-lived connection would otherwise pile them up.
    let held = true;
    const release = () => {
      if (!held) return;
      held = false;
      socket.conn.off("close", release);
      const left = (this.sockets.get(id) ?? 1) - 1;
      if (left > 0) this.sockets.set(id, left);
      else this.sockets.delete(id);
    };
    socket.once("disconnect", release);
    socket.conn.once("close", release);
    next();
  }

  /** Slots in use by this user (tests). */
  socketCount(userId: string) {
    return this.sockets.get(userId) ?? 0;
  }

  /** false when over the limit; throws when Redis is down. */
  private async allowed(userId: string, l: Limit) {
    return !(await this.limits.increment(userId, l.windowMs, l.limit, 0, l.name)).isBlocked;
  }

  handleConnection(socket: Socket) {
    const user = socket.data.user as AuthedUser;
    const staff = isChatStaff(user.role);
    const s: Session = { pending: new Map(), next: 0, closed: false, delay: REOPEN_MS };
    const stamp = (e: Partial<chat.ClientEvent>): chat.ClientEvent => ({ userId: user.id, role: user.role, requestId: "", ...e });

    const failPending = () => {
      for (const done of s.pending.values()) done({ requestId: "", errorCode: "UNAVAILABLE", errorMessage: "Chat unavailable, try again", unread: 0 });
    };
    const open = () => {
      const input = new Subject<chat.ClientEvent>();
      s.input = input;
      const reopen = (why: string) => {
        if (s.input !== input) return;
        s.input = undefined;
        failPending();
        if (s.closed) return;
        if (s.delay === REOPEN_MS) this.log.warn(`chat stream ${why}; reopening (backoff up to ${REOPEN_MAX_MS / 1000} s)`);
        socket.emit(CHAT_SERVER_EVENTS.unavailable);
        s.timer = setTimeout(open, s.delay);
        s.delay = Math.min(s.delay * 2, REOPEN_MAX_MS);
      };
      s.sub = this.svc.connect(input).subscribe({
        next: (e) => {
          if (e.ack) return s.pending.get(e.ack.requestId)?.(e.ack);
          if (e.ready) {
            s.delay = REOPEN_MS; // the stream works again
            return socket.emit(CHAT_SERVER_EVENTS.ready);
          }
          if (e.message) return socket.emit(CHAT_SERVER_EVENTS.message, messageView(e.message));
          if (e.conversationUpdated) return socket.emit(CHAT_SERVER_EVENTS.conversation, conversationView(e.conversationUpdated, staff));
          if (e.typing) return socket.emit(CHAT_SERVER_EVENTS.typing, e.typing);
          if (e.read) return socket.emit(CHAT_SERVER_EVENTS.read, e.read);
        },
        error: (e: unknown) => reopen(`failed (${String((e as { details?: string }).details ?? e)})`),
        complete: () => reopen("ended"),
      });
      input.next(stamp({ hello: {} }));
    };

    /** Validate, rate-limit, forward with a request id, answer the ack callback with the stream's Ack. */
    const request = <S extends z.ZodType>(name: string, schema: S, toEvent: (v: z.output<S>) => Partial<chat.ClientEvent>, toAck: (a: chat.Ack) => object, limit: Limit) =>
      socket.on(name, async (payload: unknown, cb?: unknown) => {
        const ack = typeof cb === "function" ? (cb as (a: ChatAck) => void) : () => undefined;
        const v = schema.safeParse(payload);
        if (!v.success) return ack(fail("INVALID_ARGUMENT", "Validation failed", v.error.issues));
        try {
          if (!(await this.allowed(user.id, limit))) return ack(fail("RATE_LIMITED", "Too many messages, slow down"));
        } catch {
          return ack(fail("UNAVAILABLE", "Chat unavailable, try again")); // Redis down
        }
        if (!s.input) return ack(fail("UNAVAILABLE", "Chat unavailable, try again"));
        const requestId = String(++s.next);
        const timer = setTimeout(() => s.pending.get(requestId)?.({ requestId, errorCode: "UNAVAILABLE", errorMessage: "No answer, try again", unread: 0 }), ACK_TIMEOUT_MS);
        s.pending.set(requestId, (a) => {
          clearTimeout(timer);
          s.pending.delete(requestId);
          ack(a.errorCode ? fail(a.errorCode as ChatErrorCode, a.errorMessage) : { ok: true, ...toAck(a) });
        });
        s.input.next(stamp({ ...toEvent(v.data), requestId }));
      });

    request(
      CHAT_CLIENT_EVENTS.start,
      chatStartSchema,
      (v) => ({ start: { productId: v.productId, orderId: v.orderId, firstMessage: v.body, clientMessageId: v.clientMessageId } }),
      (a) => ({ conversation: conversationView(a.conversation!, staff), message: messageView(a.message!) }),
      START,
    );
    request(CHAT_CLIENT_EVENTS.send, chatSendSchema, (v) => ({ send: v }), (a) => ({ message: messageView(a.message!) }), SEND);
    request(CHAT_CLIENT_EVENTS.read, chatReadSchema, (v) => ({ read: { ...v, userId: "", role: "" } }), (a) => ({ unread: a.unread }), SIGNAL);
    socket.on(CHAT_CLIENT_EVENTS.typing, async (payload: unknown) => {
      const v = chatTypingSchema.safeParse(payload);
      if (!v.success || !(await this.allowed(user.id, SIGNAL).catch(() => false))) return;
      s.input?.next(stamp({ typing: { conversationId: v.data.conversationId, userId: "", role: "" } }));
    });

    socket.once("disconnect", () => {
      s.closed = true;
      clearTimeout(s.timer);
      s.input?.complete(); // half-close: the service ends the stream
      s.input = undefined; // a request still awaiting the rate limiter answers UNAVAILABLE instead of waiting 15 s
      s.sub?.unsubscribe();
      failPending();
    });
    open();
  }
}

// ───────────── REST ─────────────

const uuid = new ZodPipe(z.string().uuid());

abstract class ChatClient implements OnModuleInit {
  protected svc!: chat.ChatServiceClient;
  constructor(private readonly client: ClientGrpc) {}
  onModuleInit() {
    this.svc = this.client.getService<chat.ChatServiceClient>(chat.CHAT_SERVICE_NAME);
  }

  protected async messages(user: AuthedUser, id: string, q: z.output<typeof chatMessagesQuerySchema>): Promise<ChatMessagePage> {
    const page = await firstValueFrom(this.svc.getMessages({ userId: user.id, role: user.role, conversationId: id, ...q }));
    return { items: page.items.map(messageView), hasMore: page.hasMore };
  }
}

/** The customer's own conversations ("My messages"). Someone else's conversation is a 404. */
@Controller("me/conversations")
@Roles("CUSTOMER")
export class MyConversationsController extends ChatClient {
  constructor(@Inject("chat") client: ClientGrpc) {
    super(client);
  }

  /** Most recent activity first, with unread counts and the last message. */
  @Get()
  @Header("Cache-Control", "no-store")
  async list(@CurrentUser() user: AuthedUser, @Query(new ZodPipe(listMyConversationsQuerySchema)) q: z.output<typeof listMyConversationsQuerySchema>): Promise<ChatConversationPage> {
    const page = await firstValueFrom(this.svc.listConversations({ userId: user.id, role: user.role, view: "all", page: q.page, pageSize: q.pageSize }));
    return { items: page.items.map((c) => conversationView(c, false)), total: page.total, page: q.page, pageSize: q.pageSize };
  }

  @Get(":id")
  @Header("Cache-Control", "no-store")
  async get(@CurrentUser() user: AuthedUser, @Param("id", uuid) id: string): Promise<ChatConversationView> {
    return conversationView(await firstValueFrom(this.svc.getConversation({ userId: user.id, role: user.role, id })), false);
  }

  /** ?afterSeq=n: the messages after n (re-sync after a reconnect); else the latest, or ?beforeSeq=n the older ones. Oldest first. */
  @Get(":id/messages")
  @Header("Cache-Control", "no-store")
  history(@CurrentUser() user: AuthedUser, @Param("id", uuid) id: string, @Query(new ZodPipe(chatMessagesQuerySchema)) q: z.output<typeof chatMessagesQuerySchema>) {
    return this.messages(user, id, q);
  }
}

/** The support inbox (ADMIN, SUPPORT_AGENT). Assign/close rules are re-checked by messaging-service. */
@Controller("admin")
@Roles(...CHAT_STAFF_ROLES)
export class SupportInboxController extends ChatClient {
  private orders!: order.OrderServiceClient;
  private users!: auth.AuthServiceClient;

  constructor(
    @Inject("chat") client: ClientGrpc,
    @Inject("order") private readonly orderClient: ClientGrpc,
    @Inject("auth") private readonly authClient: ClientGrpc,
  ) {
    super(client);
  }

  override onModuleInit() {
    super.onModuleInit();
    this.orders = this.orderClient.getService<order.OrderServiceClient>(order.ORDER_SERVICE_NAME);
    this.users = this.authClient.getService<auth.AuthServiceClient>(auth.AUTH_SERVICE_NAME);
  }

  /** view = open (default, not closed) | mine | unassigned | closed | all; customerId = one customer's. */
  @Get("conversations")
  @Header("Cache-Control", "no-store")
  async list(@CurrentUser() user: AuthedUser, @Query(new ZodPipe(listConversationsQuerySchema)) q: z.output<typeof listConversationsQuerySchema>): Promise<ChatConversationPage> {
    const page = await firstValueFrom(this.svc.listConversations({ userId: user.id, role: user.role, view: q.view, customerId: q.customerId, page: q.page, pageSize: q.pageSize }));
    return { items: page.items.map((c) => conversationView(c, true)), total: page.total, page: q.page, pageSize: q.pageSize };
  }

  /** The conversation and the customer's 5 latest orders (context sidebar). */
  @Get("conversations/:id")
  @Header("Cache-Control", "no-store")
  async get(@CurrentUser() user: AuthedUser, @Param("id", uuid) id: string): Promise<ChatConversationDetail> {
    const c = await firstValueFrom(this.svc.getConversation({ userId: user.id, role: user.role, id }));
    const recent = await firstValueFrom(this.orders.listOrders({ userId: c.customerId, page: 1, pageSize: 5 }));
    return {
      conversation: conversationView(c, true),
      recentOrders: recent.items.map((o) => ({ id: o.id, number: o.number, status: o.status, totalXaf: o.totalXaf, itemCount: o.items.reduce((n, i) => n + i.quantity, 0), createdAt: o.createdAt })),
    };
  }

  @Get("conversations/:id/messages")
  @Header("Cache-Control", "no-store")
  history(@CurrentUser() user: AuthedUser, @Param("id", uuid) id: string, @Query(new ZodPipe(chatMessagesQuerySchema)) q: z.output<typeof chatMessagesQuerySchema>) {
    return this.messages(user, id, q);
  }

  /** ADMIN: any open conversation to any active chat staff member; SUPPORT_AGENT: an unassigned one or their own. 409 if it changed meanwhile. */
  @Post("conversations/:id/assign")
  @HttpCode(200)
  async assign(@CurrentUser() user: AuthedUser, @Param("id", uuid) id: string, @Body(new ZodPipe(assignConversationSchema)) b: z.output<typeof assignConversationSchema>): Promise<ChatConversationView> {
    return conversationView(await firstValueFrom(this.svc.assignConversation({ userId: user.id, role: user.role, conversationId: id, agentId: b.agentId })), true);
  }

  @Post("conversations/:id/close")
  @HttpCode(200)
  async close(@CurrentUser() user: AuthedUser, @Param("id", uuid) id: string): Promise<ChatConversationView> {
    return conversationView(await firstValueFrom(this.svc.closeConversation({ userId: user.id, role: user.role, id })), true);
  }

  /** Who a conversation can be assigned to (active ADMIN and SUPPORT_AGENT), and the names behind assignedAgentId. */
  @Get("chat/agents")
  @Header("Cache-Control", "no-store")
  async agents(): Promise<{ id: string; fullName: string; role: Role }[]> {
    const { items } = await firstValueFrom(this.users.listStaff({}));
    return items.filter((u) => u.isActive && isChatStaff(u.role)).map((u) => ({ id: u.id, fullName: u.fullName, role: u.role as Role }));
  }
}
