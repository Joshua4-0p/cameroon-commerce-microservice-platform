import { status } from "@grpc/grpc-js";
import { Controller, Inject, Logger, type OnModuleInit } from "@nestjs/common";
import { type ClientGrpc, GrpcMethod, GrpcStreamMethod, RpcException } from "@nestjs/microservices";
import { CHAT_MESSAGE_MAX, CHAT_VIEWS, type ChatContext, type ChatErrorCode, type ChatView, isChatStaff } from "@repo/contracts";
import { Prisma, type Message } from "@repo/database";
import { auth, chat, order, product } from "@repo/proto";
import { isConnectionLost, listAuditLog, PrismaService, remote, rpcError } from "@repo/service-kit";
import { concatMap, Observable } from "rxjs";
import { ChatHub, type LiveStream, PRESENCE_REFRESH_MS } from "./hub";

export interface Caller {
  userId: string;
  role: string;
}

const sql = Prisma.sql;
const CMID = /^[A-Za-z0-9_-]{8,64}$/;

/** The gateway always stamps a valid identity; this is the service's own check (customers and chat staff only). */
function requireCaller(c: Caller) {
  if (!c.userId || !c.role) throw rpcError(status.INVALID_ARGUMENT, "user_id and role are required");
  if (c.role !== "CUSTOMER" && !isChatStaff(c.role)) throw rpcError(status.PERMISSION_DENIED, "No chat access for this role");
}
function requireStaff(c: Caller) {
  requireCaller(c);
  if (!isChatStaff(c.role)) throw rpcError(status.PERMISSION_DENIED, "Support agents and admins only");
}
function checkText(body: string, clientMessageId: string) {
  const text = body.trim();
  if (!text || text.length > CHAT_MESSAGE_MAX) throw rpcError(status.INVALID_ARGUMENT, `body: 1 to ${CHAT_MESSAGE_MAX} characters`);
  if (text.includes("\0")) throw rpcError(status.INVALID_ARGUMENT, "body: no NUL characters"); // Postgres text refuses them
  if (!CMID.test(clientMessageId)) throw rpcError(status.INVALID_ARGUMENT, "client_message_id: 8-64 letters, digits, - or _");
  return text;
}

/** A Conversation row (as Prisma or to_jsonb returns it) plus the per-caller columns of the list query. */
interface ConvRow {
  id: string;
  customerId: string;
  customerName: string;
  productId: string | null;
  orderId: string | null;
  context: unknown;
  assignedAgentId: string | null;
  status: string;
  lastSeq: number;
  lastMessageAt: Date | string;
  createdAt: Date | string;
  unread?: number;
  peerReadSeq?: number;
  lmId?: string | null;
  lmSeq?: number;
  lmSenderId?: string;
  lmSenderRole?: string;
  lmBody?: string;
  lmClientMessageId?: string;
  lmCreatedAt?: Date;
}

/** to_jsonb() writes `timestamp(3)` (UTC, no zone) without the "Z". */
const iso = (d: Date | string) => (d instanceof Date ? d : new Date(`${d}Z`)).toISOString();

export const messageView = (m: Message): chat.Message => ({
  id: m.id,
  conversationId: m.conversationId,
  seq: m.seq,
  senderId: m.senderId,
  senderRole: m.senderRole,
  body: m.body,
  clientMessageId: m.clientMessageId,
  createdAt: iso(m.createdAt),
});

export const conversationView = (c: ConvRow, online = false): chat.Conversation => ({
  id: c.id,
  customerId: c.customerId,
  customerName: c.customerName,
  productId: c.productId ?? undefined,
  orderId: c.orderId ?? undefined,
  contextJson: c.context ? JSON.stringify(c.context) : "",
  assignedAgentId: c.assignedAgentId ?? undefined,
  status: c.status,
  lastSeq: c.lastSeq,
  lastMessageAt: iso(c.lastMessageAt),
  createdAt: iso(c.createdAt),
  unreadCount: c.unread ?? 0,
  peerReadSeq: c.peerReadSeq ?? 0,
  customerOnline: online,
  lastMessage: c.lmId
    ? messageView({ id: c.lmId, conversationId: c.id, seq: c.lmSeq!, senderId: c.lmSenderId!, senderRole: c.lmSenderRole!, body: c.lmBody!, clientMessageId: c.lmClientMessageId!, createdAt: c.lmCreatedAt! })
    : undefined,
});

const ACK_CODES = new Set<string>(["INVALID_ARGUMENT", "NOT_FOUND", "PERMISSION_DENIED", "FAILED_PRECONDITION", "UNAVAILABLE"]);

/** An error as the ack's code and message. ABORTED (a concurrent change) is retryable: UNAVAILABLE. */
function ackError(e: unknown, log: Logger): { code: ChatErrorCode; message: string } {
  if (e instanceof RpcException) {
    const { code, message } = e.getError() as { code: number; message: string };
    const name = code === status.ABORTED ? "UNAVAILABLE" : status[code];
    if (ACK_CODES.has(name)) return { code: name as ChatErrorCode, message };
  }
  if (isConnectionLost(e) || (e as { code?: unknown }).code === "P2028") return { code: "UNAVAILABLE", message: "Database unavailable, try again" };
  log.error(e);
  return { code: "INTERNAL", message: "Internal server error" };
}

/**
 * Live chat (S5, F14, F21 typing, R6): the Connect stream (one per gateway socket), conversations and messages, unread
 * counts (ConversationRead), and the staff operations. Every change is fanned out through ChatHub (Redis) to every
 * replica's streams. Every write a reconnect can replay is idempotent: start and send by (sender, client_message_id),
 * read by GREATEST, assign/close by compare-and-set.
 */
@Controller()
export class ChatController implements OnModuleInit {
  private readonly log = new Logger(ChatController.name);
  private products!: product.ProductServiceClient;
  private orders!: order.OrderServiceClient;
  private users!: auth.AuthServiceClient;

  constructor(
    private readonly prisma: PrismaService,
    private readonly hub: ChatHub,
    @Inject("product") private readonly productClient: ClientGrpc,
    @Inject("order") private readonly orderClient: ClientGrpc,
    @Inject("auth") private readonly authClient: ClientGrpc,
  ) {}

  onModuleInit() {
    this.products = this.productClient.getService<product.ProductServiceClient>(product.PRODUCT_SERVICE_NAME);
    this.orders = this.orderClient.getService<order.OrderServiceClient>(order.ORDER_SERVICE_NAME);
    this.users = this.authClient.getService<auth.AuthServiceClient>(auth.AUTH_SERVICE_NAME);
  }

  private get db() {
    return this.prisma.db;
  }

  // ───────────── the stream ─────────────

  /**
   * One stream per socket. The first event must be `hello` (the gateway's stamped identity): the stream then gets live
   * events and is told `ready` (the client re-syncs over REST after it, so nothing between its last sync and the live
   * feed is missed). Events are handled one at a time, in order; each with a request_id gets an Ack.
   */
  @GrpcStreamMethod(chat.CHAT_SERVICE_NAME, "Connect")
  connect(events: Observable<chat.ClientEvent>): Observable<chat.ServerEvent> {
    return new Observable<chat.ServerEvent>((out) => {
      let me: LiveStream | undefined;
      let presence: NodeJS.Timeout | undefined;

      const handle = async (e: chat.ClientEvent) => {
        if (e.hello) {
          if (me) return;
          try {
            requireCaller(e);
          } catch (err) {
            return out.error(err);
          }
          const stream: LiveStream = { userId: e.userId, role: e.role, push: (ev) => out.next(ev) };
          me = stream;
          this.hub.add(stream);
          this.hub.touch(stream.userId);
          presence = setInterval(() => this.hub.touch(stream.userId), PRESENCE_REFRESH_MS);
          await this.hub.ready.catch(() => undefined); // Redis down: the client still works, live events come when it is back
          return out.next({ ready: {} });
        }
        const ack: chat.Ack = { requestId: e.requestId, errorCode: "", errorMessage: "", unread: 0 };
        try {
          if (!me) throw rpcError(status.FAILED_PRECONDITION, "hello first");
          if (e.userId !== me.userId || e.role !== me.role) throw rpcError(status.PERMISSION_DENIED, "Not this stream's user");
          if (e.start) Object.assign(ack, await this.start(me, e.start));
          else if (e.send) ack.message = (await this.send(me, e.send)).message;
          else if (e.read) ack.unread = await this.read(me, e.read);
          else if (e.typing) await this.typing(me, e.typing);
          else throw rpcError(status.INVALID_ARGUMENT, "Unknown event");
        } catch (err) {
          const { code, message } = ackError(err, this.log);
          ack.errorCode = code;
          ack.errorMessage = message;
        }
        if (e.requestId) out.next({ ack });
      };

      const sub = events.pipe(concatMap(handle)).subscribe({ complete: () => out.complete(), error: () => out.complete() });
      return () => {
        sub.unsubscribe();
        clearInterval(presence);
        if (me) this.hub.remove(me);
      };
    });
  }

  /** Customers only. A replay (same client_message_id) returns the conversation it started, adding nothing. */
  async start(caller: Caller, s: chat.StartConversation): Promise<{ conversation: chat.Conversation; message: chat.Message }> {
    requireCaller(caller);
    if (caller.role !== "CUSTOMER") throw rpcError(status.PERMISSION_DENIED, "Only customers start conversations");
    const text = checkText(s.firstMessage, s.clientMessageId);
    if (s.productId && s.orderId) throw rpcError(status.INVALID_ARGUMENT, "product_id or order_id, not both");
    const replay = await this.replayed(caller, s.clientMessageId);
    if (replay) return { conversation: await this.getFor(caller, replay.conversationId), message: messageView(replay) };

    const context = await this.contextOf(caller, s);
    const name = await remote(this.users.getUser({ id: caller.userId })).then(
      (u) => u.fullName,
      () => "", // a snapshot nicety: never refuse a chat because auth-service is slow
    );
    let rows: (Message & { conv: ConvRow })[];
    try {
      rows = await this.db.$queryRaw<(Message & { conv: ConvRow })[]>`
        WITH c AS (
          INSERT INTO messaging."Conversation" (id, "customerId", "customerName", "productId", "orderId", context, "lastSeq")
          VALUES (uuidv7()::text, ${caller.userId}, ${name}, ${s.productId ?? null}::text, ${s.orderId ?? null}::text, ${context ? JSON.stringify(context) : null}::jsonb, 1)
          RETURNING *
        ), m AS (
          INSERT INTO messaging."Message" (id, "conversationId", seq, "senderId", "senderRole", body, "clientMessageId")
          SELECT uuidv7()::text, c.id, 1, ${caller.userId}, ${caller.role}, ${text}, ${s.clientMessageId} FROM c
          RETURNING *
        ), r AS (
          INSERT INTO messaging."ConversationRead" ("conversationId", "userId", "lastReadSeq", "updatedAt")
          SELECT c.id, ${caller.userId}, 1, now() FROM c
        )
        SELECT m.*, to_jsonb(c.*) AS conv FROM m, c`;
    } catch (e) {
      // The same start sent twice at once: the unique (sender, client_message_id) rolled this one back.
      const again = await this.replayed(caller, s.clientMessageId);
      if (!again) throw e;
      return { conversation: await this.getFor(caller, again.conversationId), message: messageView(again) };
    }
    const { conv, ...m } = rows[0];
    const conversation = conversationView(conv);
    this.hub.publish({ customerId: caller.userId, event: { conversationUpdated: conversation } });
    this.hub.publish({ customerId: caller.userId, event: { message: messageView(m) } });
    return { conversation, message: messageView(m) };
  }

  private replayed(caller: Caller, clientMessageId: string) {
    return this.db.message.findUnique({ where: { senderId_clientMessageId: { senderId: caller.userId, clientMessageId } } });
  }

  /** F14: a snapshot of the product, or of the customer's OWN order (someone else's is NOT_FOUND: no IDOR). */
  async contextOf(caller: Caller, s: chat.StartConversation): Promise<ChatContext | undefined> {
    if (s.productId) {
      const p = await remote(this.products.getProduct({ idOrSlug: s.productId, includeInactive: false }));
      return { kind: "product", productId: p.id, slug: p.slug, title: p.title, imageUrl: p.imageUrls[0], priceXaf: p.priceXaf };
    }
    if (s.orderId) {
      const o = await remote(this.orders.getOrder({ id: s.orderId, userId: caller.userId }));
      return {
        kind: "order",
        orderId: o.id,
        number: o.number,
        status: o.status,
        totalXaf: o.totalXaf,
        itemCount: o.items.reduce((n, i) => n + i.quantity, 0),
        imageUrl: o.items.find((i) => i.imageUrl)?.imageUrl,
        createdAt: o.createdAt,
      };
    }
    return undefined;
  }

  /**
   * One statement: the conversation row is locked (FOR UPDATE: a concurrent send waits, then sees the new lastSeq) and
   * numbers the message (seq = lastSeq + 1); the conversation moves only if the message was stored, so seq stays
   * gap-free even when the same message is sent twice at once (clients resume from the highest contiguous seq). The
   * sender's read pointer moves to it. A customer's message reopens a closed conversation. Staff write only in an open
   * conversation, and a SUPPORT_AGENT only in an unassigned one or their own (ADMIN: any); a staff member's first reply
   * to an unassigned one assigns it to them (audited, F24). A replay returns the stored message.
   */
  async send(caller: Caller, s: chat.SendMessage): Promise<{ message: chat.Message; replay: boolean }> {
    requireCaller(caller);
    const text = checkText(s.body, s.clientMessageId);
    const staff = isChatStaff(caller.role);
    const admin = caller.role === "ADMIN";
    const rows = await this.db.$queryRaw<(Message & { conv: ConvRow })[]>`
      WITH c AS (
        SELECT id, "lastSeq", "assignedAgentId" FROM messaging."Conversation"
        WHERE id = ${s.conversationId}
          AND CASE WHEN ${staff}::boolean
            THEN status <> 'CLOSED' AND (${admin}::boolean OR "assignedAgentId" IS NULL OR "assignedAgentId" = ${caller.userId})
            ELSE "customerId" = ${caller.userId} END
        FOR UPDATE
      ), m AS (
        INSERT INTO messaging."Message" (id, "conversationId", seq, "senderId", "senderRole", body, "clientMessageId")
        SELECT uuidv7()::text, c.id, c."lastSeq" + 1, ${caller.userId}, ${caller.role}, ${text}, ${s.clientMessageId} FROM c
        ON CONFLICT ("senderId", "clientMessageId") DO NOTHING
        RETURNING *
      ), u AS (
        UPDATE messaging."Conversation" cv
        SET "lastSeq" = m.seq, "lastMessageAt" = now(),
            status = CASE WHEN ${staff}::boolean THEN cv.status ELSE 'OPEN'::messaging."ConversationStatus" END,
            "assignedAgentId" = CASE WHEN ${staff}::boolean THEN COALESCE(cv."assignedAgentId", ${caller.userId}) ELSE cv."assignedAgentId" END
        FROM m WHERE cv.id = m."conversationId"
        RETURNING cv.*
      ), r AS (
        INSERT INTO messaging."ConversationRead" ("conversationId", "userId", "lastReadSeq", "updatedAt")
        SELECT "conversationId", "senderId", seq, now() FROM m
        ON CONFLICT ("conversationId", "userId") DO UPDATE
          SET "lastReadSeq" = GREATEST(messaging."ConversationRead"."lastReadSeq", EXCLUDED."lastReadSeq"), "updatedAt" = now()
      ), a AS (
        INSERT INTO messaging."AuditLog" (id, "actorId", action, entity, "entityId", before, after)
        SELECT uuidv7()::text, ${caller.userId}, 'conversation.assign', 'Conversation', u.id,
          jsonb_build_object('status', u.status, 'assignedAgentId', NULL), jsonb_build_object('status', u.status, 'assignedAgentId', u."assignedAgentId")
        FROM u, c WHERE ${staff}::boolean AND c."assignedAgentId" IS NULL
      )
      SELECT m.*, to_jsonb(u.*) AS conv FROM m, u`;
    if (!rows.length) {
      const replay = await this.replayed(caller, s.clientMessageId);
      if (replay) {
        if (replay.conversationId !== s.conversationId) throw rpcError(status.FAILED_PRECONDITION, "client_message_id already used in another conversation");
        return { message: messageView(replay), replay: true };
      }
      const c = await this.db.conversation.findUnique({ where: { id: s.conversationId }, select: { customerId: true, status: true, assignedAgentId: true } });
      if (!c || (!staff && c.customerId !== caller.userId)) throw rpcError(status.NOT_FOUND, "Conversation not found");
      if (c.status === "CLOSED") throw rpcError(status.FAILED_PRECONDITION, "Conversation closed");
      if (staff && !admin && c.assignedAgentId && c.assignedAgentId !== caller.userId) throw rpcError(status.PERMISSION_DENIED, "Assigned to another agent");
      throw rpcError(status.ABORTED, "Changed at the same time elsewhere, try again"); // the same message sent twice at once
    }
    const { conv, ...m } = rows[0];
    const message = messageView(m);
    this.hub.publish({ customerId: conv.customerId, event: { message } });
    this.hub.publish({ customerId: conv.customerId, event: { conversationUpdated: conversationView(conv) } });
    return { message, replay: false };
  }

  /**
   * Read up to seq (never backwards, capped at the last message). Returns the caller's unread count left there. Any chat
   * staff member may mark any conversation read (reading is viewing, which every inbox view allows; the pointer is theirs).
   */
  async read(caller: Caller, r: chat.MarkRead): Promise<number> {
    requireCaller(caller);
    const staff = isChatStaff(caller.role);
    const rows = await this.db.$queryRaw<{ customerId: string; prev: number | null; lastReadSeq: number; unread: number }[]>`
      WITH c AS (
        SELECT cv.id, cv."customerId", cv."lastSeq",
          (SELECT p."lastReadSeq" FROM messaging."ConversationRead" p WHERE p."conversationId" = cv.id AND p."userId" = ${caller.userId}) AS prev
        FROM messaging."Conversation" cv
        WHERE cv.id = ${r.conversationId} AND (${staff}::boolean OR cv."customerId" = ${caller.userId})
      ), r AS (
        INSERT INTO messaging."ConversationRead" ("conversationId", "userId", "lastReadSeq", "updatedAt")
        SELECT c.id, ${caller.userId}, LEAST(GREATEST(${r.seq}::int, 0), c."lastSeq"), now() FROM c
        ON CONFLICT ("conversationId", "userId") DO UPDATE
          SET "lastReadSeq" = GREATEST(messaging."ConversationRead"."lastReadSeq", EXCLUDED."lastReadSeq"), "updatedAt" = now()
        RETURNING "lastReadSeq"
      )
      SELECT c."customerId", c.prev, r."lastReadSeq",
        (SELECT count(*)::int FROM messaging."Message" m WHERE m."conversationId" = c.id AND m."senderId" <> ${caller.userId} AND m.seq > r."lastReadSeq") AS unread
      FROM c, r`;
    if (!rows.length) throw rpcError(status.NOT_FOUND, "Conversation not found");
    const { customerId, prev, lastReadSeq, unread } = rows[0];
    // Only a move is news: a repeated read would fan out to every staff stream for nothing.
    if (prev === null || lastReadSeq > prev)
      this.hub.publish({ customerId, event: { read: { conversationId: r.conversationId, seq: lastReadSeq, userId: caller.userId, role: caller.role } } });
    return unread;
  }

  /**
   * At most one typing event per user and conversation every 3 s (Redis NX + TTL); the typer does not get it back. Same
   * gate as send: a customer in their own, ADMIN in any, a SUPPORT_AGENT in an unassigned one or their own.
   */
  async typing(caller: Caller, t: chat.Typing) {
    if (!(await this.hub.typing(t.conversationId, caller.userId))) return;
    const c = await this.db.conversation.findUnique({ where: { id: t.conversationId }, select: { customerId: true, assignedAgentId: true, status: true } });
    if (!c) return;
    if (!isChatStaff(caller.role) ? c.customerId !== caller.userId : c.status === "CLOSED" || (caller.role !== "ADMIN" && c.assignedAgentId && c.assignedAgentId !== caller.userId)) return;
    this.hub.publish({ customerId: c.customerId, except: caller.userId, event: { typing: { conversationId: t.conversationId, userId: caller.userId, role: caller.role } } });
  }

  // ───────────── queries ─────────────

  /** Conversations with the caller's unread count, the peer's read position and the last message. */
  private async rows(caller: Caller, where: Prisma.Sql, page?: { take: number; skip: number }): Promise<chat.Conversation[]> {
    const staff = isChatStaff(caller.role);
    const rows = await this.db.$queryRaw<ConvRow[]>`
      SELECT c.*,
        (SELECT count(*)::int FROM messaging."Message" m
          WHERE m."conversationId" = c.id AND m."senderId" <> ${caller.userId} AND m.seq > COALESCE(r."lastReadSeq", 0)) AS unread,
        COALESCE((SELECT max(p."lastReadSeq") FROM messaging."ConversationRead" p
          WHERE p."conversationId" = c.id AND (p."userId" = c."customerId") = ${staff}::boolean), 0)::int AS "peerReadSeq",
        lm.id AS "lmId", lm.seq AS "lmSeq", lm."senderId" AS "lmSenderId", lm."senderRole" AS "lmSenderRole", lm.body AS "lmBody",
        lm."clientMessageId" AS "lmClientMessageId", lm."createdAt" AS "lmCreatedAt"
      FROM messaging."Conversation" c
      LEFT JOIN messaging."ConversationRead" r ON r."conversationId" = c.id AND r."userId" = ${caller.userId}
      LEFT JOIN messaging."Message" lm ON lm."conversationId" = c.id AND lm.seq = c."lastSeq"
      WHERE ${where}
      ORDER BY c."lastMessageAt" DESC, c.id DESC
      ${page ? sql`LIMIT ${page.take} OFFSET ${page.skip}` : Prisma.empty}`;
    const online = staff ? await this.hub.online([...new Set(rows.map((c) => c.customerId))]) : new Set<string>();
    return rows.map((c) => conversationView(c, online.has(c.customerId)));
  }

  /** Customers: their own (anything else is NOT_FOUND). Chat staff: any. */
  private access(caller: Caller) {
    return isChatStaff(caller.role) ? sql`TRUE` : sql`c."customerId" = ${caller.userId}`;
  }

  async getFor(caller: Caller, id: string): Promise<chat.Conversation> {
    const [c] = await this.rows(caller, sql`c.id = ${id} AND ${this.access(caller)}`);
    if (!c) throw rpcError(status.NOT_FOUND, "Conversation not found");
    return c;
  }

  /** messaging.AuditLog (assign, close) for the admin viewer (F24). */
  @GrpcMethod(chat.CHAT_SERVICE_NAME)
  listAuditLog(req: chat.AuditLogRequest): Promise<chat.AuditLogPage> {
    return listAuditLog(this.prisma.db.messagingAuditLog, req);
  }

  /** Customers: their own, whatever `view`. Staff: open (not closed) | mine | unassigned | closed | all, optionally one customer's. */
  @GrpcMethod(chat.CHAT_SERVICE_NAME)
  async listConversations(req: chat.ListConversationsRequest): Promise<chat.ConversationPage> {
    requireCaller(req);
    const view = (req.view || "open") as ChatView;
    if (!(CHAT_VIEWS as readonly string[]).includes(view)) throw rpcError(status.INVALID_ARGUMENT, "view: unknown");
    const byView = {
      open: sql`c.status <> 'CLOSED'`,
      mine: sql`c."assignedAgentId" = ${req.userId} AND c.status <> 'CLOSED'`,
      unassigned: sql`c."assignedAgentId" IS NULL AND c.status <> 'CLOSED'`,
      closed: sql`c.status = 'CLOSED'`,
      all: sql`TRUE`,
    }[view];
    const where = isChatStaff(req.role)
      ? sql`${byView} AND ${req.customerId ? sql`c."customerId" = ${req.customerId}` : sql`TRUE`}`
      : this.access(req);
    const take = Math.min(Math.max(req.pageSize || 20, 1), 50);
    const skip = (Math.max(req.page || 1, 1) - 1) * take;
    const [items, [{ n }]] = await Promise.all([
      this.rows(req, where, { take, skip }),
      this.db.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM messaging."Conversation" c WHERE ${where}`,
    ]);
    return { items, total: n };
  }

  @GrpcMethod(chat.CHAT_SERVICE_NAME)
  getConversation(req: chat.ConversationRef): Promise<chat.Conversation> {
    requireCaller(req);
    return this.getFor(req, req.id);
  }

  /** after_seq: the next ones (resume after a reconnect). Else the latest, or those before before_seq. Always oldest first. */
  @GrpcMethod(chat.CHAT_SERVICE_NAME)
  async getMessages(req: chat.GetMessagesRequest): Promise<chat.MessagePage> {
    requireCaller(req);
    const c = await this.db.conversation.findUnique({ where: { id: req.conversationId }, select: { customerId: true } });
    if (!c || (!isChatStaff(req.role) && c.customerId !== req.userId)) throw rpcError(status.NOT_FOUND, "Conversation not found");
    const limit = Math.min(Math.max(req.limit || 50, 1), 100);
    const forward = req.afterSeq !== undefined;
    const rows = await this.db.message.findMany({
      where: { conversationId: req.conversationId, seq: forward ? { gt: req.afterSeq } : req.beforeSeq !== undefined ? { lt: req.beforeSeq } : undefined },
      orderBy: { seq: forward ? "asc" : "desc" },
      take: limit + 1,
    });
    const page = rows.slice(0, limit);
    return { items: (forward ? page : page.reverse()).map(messageView), hasMore: rows.length > limit };
  }

  // ───────────── staff operations ─────────────

  /**
   * ADMIN: any open conversation, to any active chat staff member. SUPPORT_AGENT: an unassigned one or their own, to
   * themselves or another chat staff member (taking over a colleague's is PERMISSION_DENIED). Compare-and-set: two
   * agents taking the same conversation at once, one wins, the other gets ABORTED. Audited in the same statement.
   */
  @GrpcMethod(chat.CHAT_SERVICE_NAME)
  async assignConversation(req: chat.AssignRequest): Promise<chat.Conversation> {
    requireStaff(req);
    if (!req.agentId) throw rpcError(status.INVALID_ARGUMENT, "agent_id is required");
    const c = await this.db.conversation.findUnique({ where: { id: req.conversationId } });
    if (!c) throw rpcError(status.NOT_FOUND, "Conversation not found");
    if (c.status === "CLOSED") throw rpcError(status.FAILED_PRECONDITION, "Conversation closed");
    if (req.role !== "ADMIN" && c.assignedAgentId && c.assignedAgentId !== req.userId) throw rpcError(status.PERMISSION_DENIED, "Assigned to another agent");
    if (c.assignedAgentId === req.agentId) return this.getFor(req, c.id);
    if (req.agentId !== req.userId) await this.requireAgent(req.agentId);
    await this.audited(req, "conversation.assign", c, sql`"assignedAgentId" = ${req.agentId}`, { assignedAgentId: req.agentId });
    return this.getFor(req, c.id);
  }

  /** ADMIN: any. SUPPORT_AGENT: unassigned or their own. Closing a closed one is a no-op. */
  @GrpcMethod(chat.CHAT_SERVICE_NAME)
  async closeConversation(req: chat.ConversationRef): Promise<chat.Conversation> {
    requireStaff(req);
    const c = await this.db.conversation.findUnique({ where: { id: req.id } });
    if (!c) throw rpcError(status.NOT_FOUND, "Conversation not found");
    if (c.status === "CLOSED") return this.getFor(req, c.id);
    if (req.role !== "ADMIN" && c.assignedAgentId && c.assignedAgentId !== req.userId) throw rpcError(status.PERMISSION_DENIED, "Assigned to another agent");
    await this.audited(req, "conversation.close", c, sql`status = 'CLOSED'`, { status: "CLOSED" });
    return this.getFor(req, c.id);
  }

  private async requireAgent(id: string) {
    const u = await remote(this.users.getUser({ id })).catch((e: unknown) => {
      if (e instanceof RpcException && (e.getError() as { code: number }).code === status.NOT_FOUND) return undefined;
      throw e;
    });
    if (!u?.isActive || !isChatStaff(u.role)) throw rpcError(status.INVALID_ARGUMENT, "agent_id: not an active support agent or admin");
  }

  /** The change only if the conversation is still as read (status, assignee), with its AuditLog row, in one statement. */
  private async audited(caller: Caller, action: string, c: { id: string; status: string; assignedAgentId: string | null; customerId: string }, set: Prisma.Sql, after: object) {
    const before = { status: c.status, assignedAgentId: c.assignedAgentId };
    const rows = await this.db.$queryRaw<{ conv: ConvRow }[]>`
      WITH u AS (
        UPDATE messaging."Conversation" SET ${set}
        WHERE id = ${c.id} AND status <> 'CLOSED' AND "assignedAgentId" IS NOT DISTINCT FROM ${c.assignedAgentId}::text
        RETURNING *
      ), a AS (
        INSERT INTO messaging."AuditLog" (id, "actorId", action, entity, "entityId", before, after)
        SELECT uuidv7()::text, ${caller.userId}, ${action}, 'Conversation', u.id, ${JSON.stringify(before)}::jsonb, ${JSON.stringify({ ...before, ...after })}::jsonb FROM u
      )
      SELECT to_jsonb(u.*) AS conv FROM u`;
    if (!rows.length) throw rpcError(status.ABORTED, "Changed at the same time elsewhere, try again");
    this.hub.publish({ customerId: c.customerId, event: { conversationUpdated: conversationView(rows[0].conv) } });
  }
}
