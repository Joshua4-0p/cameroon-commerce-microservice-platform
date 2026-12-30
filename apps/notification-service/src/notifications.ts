import { status } from "@grpc/grpc-js";
import { Controller, Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { type ClientGrpc, GrpcMethod } from "@nestjs/microservices";
import { asLocale, type DomainEvent, type EmailTopic, NOTIFICATION_TYPES, type NotificationType, STAFF_ROLES } from "@repo/contracts";
import { Prisma, type Notification as Row } from "@repo/database";
import { auth, notification } from "@repo/proto";
import { type Consumer, consumeEvents, PrismaService, Rabbit, remote, rpcError } from "@repo/service-kit";
import { Observable, Subject } from "rxjs";
import { EmailSender } from "./email";
import { emailDefaults, emailHtml, mePush, plan, type StaffMember } from "./routing";

const STAFF_TTL_MS = 60_000;
/** The event consumer starts when the first gateway subscribes, or after this, so a backlog is not pushed into the void. */
const START_WITHOUT_SUBSCRIBER_MS = 5_000;
const TOPIC_COLUMN: Record<EmailTopic, string> = { orders: "emailOrders", payments: "emailPayments", stock: "emailStock" };

/**
 * Active staff from auth-service (ListStaff; no access to the auth schema, R1), cached a minute: a role change or a new
 * staff member is routed within a minute. While auth-service is down the last list is used; with none, the event is retried.
 */
@Injectable()
export class StaffDirectory implements OnModuleInit {
  private auth!: auth.AuthServiceClient;
  private cache?: { at: number; staff: StaffMember[] };

  constructor(@Inject("auth") private readonly client: ClientGrpc) {}

  onModuleInit() {
    this.auth = this.client.getService<auth.AuthServiceClient>(auth.AUTH_SERVICE_NAME);
  }

  async list(): Promise<StaffMember[]> {
    if (this.cache && Date.now() - this.cache.at < STAFF_TTL_MS) return this.cache.staff;
    try {
      const { items } = await remote(this.auth.listStaff({}));
      const staff = items.filter((u) => u.isActive).map((u) => ({ id: u.id, role: u.role, locale: asLocale(u.locale), email: u.email || undefined }));
      this.cache = { at: Date.now(), staff };
      return staff;
    } catch (e) {
      if (this.cache) return this.cache.staff;
      throw e;
    }
  }
}

const toView = (n: Pick<Row, "id" | "type" | "title" | "body" | "data" | "readAt" | "createdAt">): notification.Notification => ({
  id: n.id,
  type: n.type,
  title: n.title,
  body: n.body,
  dataJson: JSON.stringify(n.data),
  readAt: n.readAt?.toISOString(),
  createdAt: n.createdAt.toISOString(),
});

const requireRecipient = (id: string) => {
  if (!id) throw rpcError(status.INVALID_ARGUMENT, "recipientId is required");
};

/**
 * Staff notifications (S6, F13): the event consumer stores one Notification per recipient (routing.ts) and pushes it
 * on Subscribe; the gateway relays it to the recipient's /admin sockets. The customer's own order and payment updates
 * go to /me the same way, without being stored. Plus the bell/centre queries and the email preferences.
 */
@Controller()
export class NotificationController
  implements Pick<notification.NotificationServiceController, "listNotifications" | "countUnread" | "countByType" | "markRead" | "getPreferences" | "setPreferences" | "subscribe">, OnModuleInit, OnModuleDestroy
{
  private readonly log = new Logger(NotificationController.name);
  private readonly pushes = new Subject<notification.Push>();
  private consumer?: Consumer;
  private startTimer?: NodeJS.Timeout;
  webUrl = process.env.WEB_URL ?? "http://localhost:3000";

  constructor(
    private readonly prisma: PrismaService,
    private readonly rabbit: Rabbit,
    private readonly staff: StaffDirectory,
    private readonly email: EmailSender,
  ) {}

  onModuleInit() {
    this.startTimer = setTimeout(() => this.startConsuming(), START_WITHOUT_SUBSCRIBER_MS).unref();
  }

  async onModuleDestroy() {
    clearTimeout(this.startTimer);
    await this.consumer?.close();
    this.pushes.complete();
  }

  private startConsuming() {
    clearTimeout(this.startTimer);
    this.consumer ??= consumeEvents(this.rabbit, "notification-service.events", (e) => this.handle(e), { concurrency: 4 });
  }

  /**
   * One event (at-least-once): the /me push (harmless when repeated: the page refetches), then the notifications, which
   * are inserted together with their emails in ONE statement; a redelivery inserts nothing, so nothing is pushed or
   * emailed twice.
   */
  async handle(e: DomainEvent) {
    const me = mePush(e);
    if (me) this.pushes.next({ channel: "me", recipientId: me.recipientId, event: me.event, dataJson: JSON.stringify(me.data) });
    const p = plan(e, await this.staff.list());
    if (!p?.recipients.length) return;
    const rows = p.recipients.map((r) => {
      const t = p.text(r.locale);
      return {
        recipientId: r.id,
        title: t.title,
        body: t.body,
        email: p.topic ? (r.email ?? null) : null,
        emailDefault: p.topic ? emailDefaults(r.role)[p.topic] : false,
        subject: t.title,
        html: p.topic && r.email ? emailHtml(r.locale, t, p.data.link, this.webUrl) : null,
      };
    });
    const column = Prisma.raw(`"${TOPIC_COLUMN[p.topic ?? "orders"]}"`); // a constant from the table above
    const created = await this.prisma.db.$queryRaw<(Row & { emails: number })[]>`
      WITH r AS (
        SELECT * FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb)
          AS x("recipientId" text, title text, body text, email text, "emailDefault" boolean, subject text, html text)
      ), n AS (
        INSERT INTO notifications."Notification" (id, "recipientId", type, title, body, data, "dedupeKey")
        SELECT uuidv7()::text, r."recipientId", ${p.type}, r.title, r.body, ${JSON.stringify(p.data)}::jsonb, ${p.dedupeKey} FROM r
        ON CONFLICT ("recipientId", "dedupeKey") DO NOTHING
        RETURNING id, "recipientId", type, title, body, data, "readAt", "createdAt"
      ), e AS (
        INSERT INTO notifications."EmailLog" (id, "notificationId", "to", subject, html)
        SELECT uuidv7()::text, n.id, r.email, r.subject, r.html
        FROM n JOIN r ON r."recipientId" = n."recipientId"
        LEFT JOIN notifications."NotificationPreference" pref ON pref."userId" = n."recipientId"
        WHERE r.email IS NOT NULL AND r.html IS NOT NULL AND COALESCE(pref.${column}, r."emailDefault")
        RETURNING id
      )
      SELECT n.*, (SELECT count(*) FROM e)::int AS emails FROM n`;
    for (const n of created) this.pushes.next({ channel: "admin", recipientId: n.recipientId, event: "notification", dataJson: JSON.stringify(viewJson(n)) });
    if (created.some((n) => n.emails > 0)) this.email.kick();
  }

  /** Server stream: every push, to every subscriber (each gateway instance relays to its own sockets). */
  @GrpcMethod(notification.NOTIFICATION_SERVICE_NAME)
  subscribe(): Observable<notification.Push> {
    this.log.log("a gateway subscribed");
    this.startConsuming();
    return this.pushes.asObservable();
  }

  /** Newest first; `cursor` = the last id of the previous page (ids are UUIDv7, so time-ordered). */
  @GrpcMethod(notification.NOTIFICATION_SERVICE_NAME)
  async listNotifications(req: notification.ListNotificationsRequest): Promise<notification.NotificationPage> {
    requireRecipient(req.recipientId);
    const types = req.types.filter((t): t is NotificationType => (NOTIFICATION_TYPES as readonly string[]).includes(t));
    if (types.length !== req.types.length) throw rpcError(status.INVALID_ARGUMENT, "types: unknown notification type");
    const limit = Math.min(Math.max(req.limit || 20, 1), 50);
    const db = this.prisma.db;
    const [items, unread] = await Promise.all([
      db.notification.findMany({
        where: {
          recipientId: req.recipientId,
          ...(req.unreadOnly ? { readAt: null } : {}),
          ...(types.length ? { type: { in: types } } : {}),
          ...(req.cursor ? { id: { lt: req.cursor } } : {}),
        },
        orderBy: { id: "desc" },
        take: limit + 1,
      }),
      db.notification.count({ where: { recipientId: req.recipientId, readAt: null } }),
    ]);
    const page = items.slice(0, limit);
    return { items: page.map(toView), nextCursor: items.length > limit ? page.at(-1)!.id : undefined, unread };
  }

  @GrpcMethod(notification.NOTIFICATION_SERVICE_NAME)
  async countUnread(req: notification.Recipient): Promise<notification.UnreadCount> {
    requireRecipient(req.recipientId);
    return { unread: await this.prisma.db.notification.count({ where: { recipientId: req.recipientId, readAt: null } }) };
  }

  /** Per type: unread and total (the centre's group tabs; T7b m3). One grouped query on the recipient's index. */
  @GrpcMethod(notification.NOTIFICATION_SERVICE_NAME)
  async countByType(req: notification.Recipient): Promise<notification.TypeCounts> {
    requireRecipient(req.recipientId);
    const rows = await this.prisma.db.$queryRaw<{ type: string; unread: number; total: number }[]>`
      SELECT type, count(*) FILTER (WHERE "readAt" IS NULL)::int AS unread, count(*)::int AS total
      FROM notifications."Notification" WHERE "recipientId" = ${req.recipientId} GROUP BY type ORDER BY type`;
    return { items: rows };
  }

  /** Some of the recipient's notifications, or all (`all`); someone else's ids are ignored. Returns the new unread count. */
  @GrpcMethod(notification.NOTIFICATION_SERVICE_NAME)
  async markRead(req: notification.MarkReadRequest): Promise<notification.UnreadCount> {
    requireRecipient(req.recipientId);
    if (!req.all && !req.ids.length) throw rpcError(status.INVALID_ARGUMENT, "ids or all is required");
    await this.prisma.db.notification.updateMany({
      where: { recipientId: req.recipientId, readAt: null, ...(req.all ? {} : { id: { in: req.ids } }) },
      data: { readAt: new Date() },
    });
    return this.countUnread({ recipientId: req.recipientId, role: "" });
  }

  @GrpcMethod(notification.NOTIFICATION_SERVICE_NAME)
  async getPreferences(req: notification.Recipient): Promise<notification.Preferences> {
    requireRecipient(req.recipientId);
    const saved = await this.prisma.db.notificationPreference.findUnique({ where: { userId: req.recipientId } });
    const d = emailDefaults(req.role);
    return {
      recipientId: req.recipientId,
      role: req.role,
      emailOrders: saved?.emailOrders ?? d.orders,
      emailPayments: saved?.emailPayments ?? d.payments,
      emailStock: saved?.emailStock ?? d.stock,
    };
  }

  @GrpcMethod(notification.NOTIFICATION_SERVICE_NAME)
  async setPreferences(req: notification.Preferences): Promise<notification.Preferences> {
    requireRecipient(req.recipientId);
    if (!(STAFF_ROLES as readonly string[]).includes(req.role)) throw rpcError(status.PERMISSION_DENIED, "Staff only");
    const data = { emailOrders: req.emailOrders, emailPayments: req.emailPayments, emailStock: req.emailStock, updatedAt: new Date() };
    await this.prisma.db.notificationPreference.upsert({ where: { userId: req.recipientId }, create: { userId: req.recipientId, ...data }, update: data });
    return this.getPreferences(req);
  }
}

/** The NotificationView the /admin socket gets (same as the REST items). */
function viewJson(n: Pick<Row, "id" | "type" | "title" | "body" | "data" | "readAt" | "createdAt">) {
  return { id: n.id, type: n.type, title: n.title, body: n.body, data: n.data, readAt: n.readAt?.toISOString(), createdAt: n.createdAt.toISOString() };
}
