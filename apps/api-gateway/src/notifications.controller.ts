import { Body, Controller, Get, Header, HttpCode, Inject, type OnModuleInit, Post, Put, Query } from "@nestjs/common";
import type { ClientGrpc } from "@nestjs/microservices";
import {
  type EmailPreferences,
  type NotificationCounts,
  emailPreferencesSchema,
  listNotificationsQuerySchema,
  markReadSchema,
  NOTIFICATION_GROUPS,
  type NotificationPage,
  type NotificationView,
  STAFF_ROLES,
  type z,
} from "@repo/contracts";
import { notification } from "@repo/proto";
import { firstValueFrom } from "rxjs";
import { type AuthedUser, CurrentUser, Roles } from "./auth.guard";
import { ZodPipe } from "./zod.pipe";

const toView = (n: notification.Notification): NotificationView => ({
  id: n.id,
  type: n.type as NotificationView["type"],
  title: n.title,
  body: n.body,
  data: JSON.parse(n.dataJson) as NotificationView["data"],
  readAt: n.readAt,
  createdAt: n.createdAt,
});
const toPrefs = (p: notification.Preferences): EmailPreferences => ({ orders: p.emailOrders, payments: p.emailPayments, stock: p.emailStock });

/** The staff member's own notifications (bell + centre, F13) and email choices. Always the token subject's. */
@Controller("admin")
@Roles(...STAFF_ROLES)
export class NotificationsController implements OnModuleInit {
  private svc!: notification.NotificationServiceClient;

  constructor(@Inject("notification") private readonly client: ClientGrpc) {}

  onModuleInit() {
    this.svc = this.client.getService<notification.NotificationServiceClient>(notification.NOTIFICATION_SERVICE_NAME);
  }

  @Get("notifications")
  @Header("Cache-Control", "no-store")
  async list(@CurrentUser() user: AuthedUser, @Query(new ZodPipe(listNotificationsQuerySchema)) q: z.output<typeof listNotificationsQuerySchema>): Promise<NotificationPage> {
    const page = await firstValueFrom(
      this.svc.listNotifications({ recipientId: user.id, unreadOnly: q.unread, types: q.group ? [...NOTIFICATION_GROUPS[q.group]] : [], cursor: q.cursor, limit: q.limit }),
    );
    return { items: page.items.map(toView), nextCursor: page.nextCursor, unread: page.unread };
  }

  @Get("notifications/unread-count")
  @Header("Cache-Control", "no-store")
  unread(@CurrentUser() user: AuthedUser): Promise<{ unread: number }> {
    return firstValueFrom(this.svc.countUnread({ recipientId: user.id, role: user.role }));
  }

  /** The centre's group tabs: unread and total per group, and overall. */
  @Get("notifications/counts")
  @Header("Cache-Control", "no-store")
  async counts(@CurrentUser() user: AuthedUser): Promise<NotificationCounts> {
    const { items } = await firstValueFrom(this.svc.countByType({ recipientId: user.id, role: user.role }));
    const sum = (types: readonly string[]) =>
      items.filter((c) => types.includes(c.type)).reduce((t, c) => ({ unread: t.unread + c.unread, total: t.total + c.total }), { unread: 0, total: 0 });
    return {
      all: sum(items.map((c) => c.type)),
      groups: Object.fromEntries(Object.entries(NOTIFICATION_GROUPS).map(([g, types]) => [g, sum(types)])) as NotificationCounts["groups"],
    };
  }

  /** `{ids: [...]}` or `{all: true}`; returns the new unread count. Someone else's ids are ignored. */
  @Post("notifications/read")
  @HttpCode(200)
  read(@CurrentUser() user: AuthedUser, @Body(new ZodPipe(markReadSchema)) b: z.output<typeof markReadSchema>): Promise<{ unread: number }> {
    return firstValueFrom(this.svc.markRead({ recipientId: user.id, ids: "ids" in b ? b.ids : [], all: "all" in b }));
  }

  @Get("notification-preferences")
  @Header("Cache-Control", "no-store")
  async preferences(@CurrentUser() user: AuthedUser): Promise<EmailPreferences> {
    return toPrefs(await firstValueFrom(this.svc.getPreferences({ recipientId: user.id, role: user.role })));
  }

  @Put("notification-preferences")
  async setPreferences(@CurrentUser() user: AuthedUser, @Body(new ZodPipe(emailPreferencesSchema)) b: EmailPreferences): Promise<EmailPreferences> {
    return toPrefs(await firstValueFrom(this.svc.setPreferences({ recipientId: user.id, role: user.role, emailOrders: b.orders, emailPayments: b.payments, emailStock: b.stock })));
  }
}
