// Realtime (S6, F13, F06 push): Socket.IO namespaces /admin (staff notifications) and /me (the signed-in user's own
// order and payment updates). Both authenticate the handshake with the same httpOnly access cookie as the REST API.
// One gRPC stream (notification-service Subscribe) per gateway instance feeds them: every instance gets every push and
// emits it to its own sockets, so several gateway instances need no Socket.IO Redis adapter for this (Phase 8's chat
// adds one if it broadcasts across instances).
import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import type { ClientGrpc } from "@nestjs/microservices";
import { type OnGatewayConnection, type OnGatewayInit, WebSocketGateway } from "@nestjs/websockets";
import { ACCESS_COOKIE, ADMIN_NAMESPACE, ME_NAMESPACE, STAFF_ROLES } from "@repo/contracts";
import { notification } from "@repo/proto";
import type { Subscription } from "rxjs";
import type { Namespace, Socket } from "socket.io";
import { type HttpReq, readCookie, verifyAccess } from "./auth.guard";

/** Same list as the REST CORS (main.ts). */
export const allowedOrigins = () => process.env.CORS_ORIGIN?.split(",") ?? ["http://localhost:3000"];
const room = (userId: string) => `user:${userId}`;

const refuse = (code: string) => Object.assign(new Error(code), { data: { code } });

/**
 * Handshake check, in order: the Origin is one of ours (a WebSocket is not covered by CORS: this stops another site
 * from opening one with the user's cookie), the access cookie verifies (R3), no pending password change, and for
 * /admin a staff role. The client sees `connect_error` with err.message = FORBIDDEN_ORIGIN | UNAUTHENTICATED |
 * PASSWORD_CHANGE_REQUIRED | PERMISSION_DENIED. The socket is closed when the access token expires (15 min): the
 * client refreshes the session and reconnects.
 */
export function socketAuth(staffOnly: boolean) {
  return (socket: Socket, next: (err?: Error) => void) => {
    const origin = socket.handshake.headers.origin;
    if (!origin || !allowedOrigins().includes(origin)) return next(refuse("FORBIDDEN_ORIGIN"));
    const token = readCookie({ headers: socket.handshake.headers } as HttpReq, ACCESS_COOKIE);
    if (!token) return next(refuse("UNAUTHENTICATED"));
    verifyAccess(token).then(
      (user) => {
        if (user.mustChangePassword) return next(refuse("PASSWORD_CHANGE_REQUIRED"));
        if (staffOnly && !(STAFF_ROLES as readonly string[]).includes(user.role)) return next(refuse("PERMISSION_DENIED"));
        socket.data.user = user;
        const timer = setTimeout(() => socket.disconnect(true), Math.max(user.exp * 1000 - Date.now(), 0));
        socket.once("disconnect", () => clearTimeout(timer));
        next();
      },
      () => next(refuse("UNAUTHENTICATED")),
    );
  };
}

abstract class UserSockets implements OnGatewayInit, OnGatewayConnection {
  nsp?: Namespace;
  protected abstract staffOnly: boolean;

  afterInit(nsp: Namespace) {
    this.nsp = nsp;
    nsp.use(socketAuth(this.staffOnly));
  }

  /** Each user's sockets (tabs, devices) share a room. Nothing is accepted from the client: push only. */
  async handleConnection(socket: Socket) {
    await socket.join(room((socket.data.user as { id: string }).id));
  }

  emit(userId: string, event: string, data: unknown) {
    this.nsp?.to(room(userId)).emit(event, data);
  }
}

const options = () => ({ cors: { origin: allowedOrigins(), credentials: true }, serveClient: false });

/** /admin: staff only; event "notification" (NotificationView). */
@WebSocketGateway({ namespace: ADMIN_NAMESPACE, ...options() })
export class AdminSockets extends UserSockets {
  protected staffOnly = true;
}

/** /me: any signed-in user; their own "order.status_changed", "payment.succeeded", "payment.failed". */
@WebSocketGateway({ namespace: ME_NAMESPACE, ...options() })
export class MeSockets extends UserSockets {
  protected staffOnly = false;
}

const RESUBSCRIBE_MS = 1_000;

/** Keeps one Subscribe stream open to notification-service (re-opened 1 s after it ends) and emits each push. */
@Injectable()
export class PushRelay implements OnModuleInit, OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(PushRelay.name);
  private svc!: notification.NotificationServiceClient;
  private sub?: Subscription;
  private timer?: NodeJS.Timeout;
  private stopped = false;
  private failing = false;

  constructor(
    @Inject("notification") private readonly client: ClientGrpc,
    private readonly admin: AdminSockets,
    private readonly me: MeSockets,
  ) {}

  onModuleInit() {
    this.svc = this.client.getService<notification.NotificationServiceClient>(notification.NOTIFICATION_SERVICE_NAME);
  }

  onApplicationBootstrap() {
    this.open();
  }

  onModuleDestroy() {
    this.stopped = true;
    clearTimeout(this.timer);
    this.sub?.unsubscribe();
  }

  private open() {
    const again = (why: string) => {
      if (!this.failing) this.log.warn(`notification stream ${why}; reopening every ${RESUBSCRIBE_MS} ms`);
      this.failing = true;
      if (!this.stopped) this.timer = setTimeout(() => this.open(), RESUBSCRIBE_MS);
    };
    this.sub = this.svc.subscribe({ audience: "" }).subscribe({
      next: (p) => {
        if (this.failing) this.log.log("notification stream back");
        this.failing = false;
        this.relay(p);
      },
      error: (e: unknown) => again(`failed (${String((e as { details?: string }).details ?? e)})`),
      complete: () => again("ended"),
    });
  }

  relay(p: notification.Push) {
    const target = p.channel === "admin" ? this.admin : p.channel === "me" ? this.me : undefined;
    target?.emit(p.recipientId, p.event, JSON.parse(p.dataJson));
  }
}
