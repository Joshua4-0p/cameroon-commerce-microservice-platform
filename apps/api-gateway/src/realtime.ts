// Realtime (S6, F13, F06 push): Socket.IO namespaces /admin (staff notifications) and /me (the signed-in user's own
// order and payment updates); /chat is in chat.ts. All authenticate the handshake with the same httpOnly access cookie
// as the REST API. One gRPC stream (notification-service Subscribe) per gateway instance feeds /admin and /me: every
// instance gets every push and emits it to its OWN sockets only (`local`), because the Socket.IO Redis adapter
// (RedisIoAdapter, Phase 8) would otherwise repeat each emit on every instance.
import { isIP } from "node:net";
import { Inject, type INestApplication, type INestApplicationContext, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import type { ClientGrpc } from "@nestjs/microservices";
import { type OnGatewayConnection, type OnGatewayInit, WebSocketGateway } from "@nestjs/websockets";
import { IoAdapter } from "@nestjs/platform-socket.io";
import { createAdapter } from "@socket.io/redis-adapter";
import { ACCESS_COOKIE, ADMIN_NAMESPACE, ME_NAMESPACE, type Role, STAFF_ROLES } from "@repo/contracts";
import { notification } from "@repo/proto";
import type { Subscription } from "rxjs";
import proxyaddr from "proxy-addr";
import { createClient } from "redis";
import type { Namespace, Server, ServerOptions, Socket } from "socket.io";
import { type HttpReq, readCookie, verifyAccess } from "./auth.guard";

/** Same list as the REST CORS (main.ts). */
export const allowedOrigins = () => process.env.CORS_ORIGIN?.split(",") ?? ["http://localhost:3000"];
const room = (userId: string) => `user:${userId}`;

const refuse = (code: string) => Object.assign(new Error(code), { data: { code } });

/**
 * Handshake check, in order: the Origin is one of ours (a WebSocket is not covered by CORS: this stops another site
 * from opening one with the user's cookie), the access cookie verifies (R3), no pending password change, and the role
 * is one of `roles` (all roles when omitted). The client sees `connect_error` with err.message = FORBIDDEN_ORIGIN | UNAUTHENTICATED |
 * PASSWORD_CHANGE_REQUIRED | PERMISSION_DENIED. The socket is closed when the access token expires (15 min): the
 * client refreshes the session and reconnects.
 */
export function socketAuth(roles?: readonly Role[]) {
  return (socket: Socket, next: (err?: Error) => void) => {
    const origin = socket.handshake.headers.origin;
    if (!origin || !allowedOrigins().includes(origin)) return next(refuse("FORBIDDEN_ORIGIN"));
    const token = readCookie({ headers: socket.handshake.headers } as HttpReq, ACCESS_COOKIE);
    if (!token) return next(refuse("UNAUTHENTICATED"));
    verifyAccess(token).then(
      (user) => {
        if (user.mustChangePassword) return next(refuse("PASSWORD_CHANGE_REQUIRED"));
        if (roles && !roles.includes(user.role)) return next(refuse("PERMISSION_DENIED"));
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
  protected abstract roles?: readonly Role[];

  afterInit(nsp: Namespace) {
    this.nsp = nsp;
    nsp.use(socketAuth(this.roles));
  }

  /** Each user's sockets (tabs, devices) share a room. Nothing is accepted from the client: push only. */
  async handleConnection(socket: Socket) {
    await socket.join(room((socket.data.user as { id: string }).id));
  }

  emit(userId: string, event: string, data: unknown) {
    this.nsp?.local.to(room(userId)).emit(event, data);
  }
}

const options = () => ({ cors: { origin: allowedOrigins(), credentials: true }, serveClient: false });

/** /admin: staff only; event "notification" (NotificationView). */
@WebSocketGateway({ namespace: ADMIN_NAMESPACE, ...options() })
export class AdminSockets extends UserSockets {
  protected roles = STAFF_ROLES;
}

/** /me: any signed-in user; their own "order.status_changed", "payment.succeeded", "payment.failed". */
@WebSocketGateway({ namespace: ME_NAMESPACE, ...options() })
export class MeSockets extends UserSockets {
  protected roles = undefined;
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

type TrustFn = (addr: string, hop: number) => boolean;
type HandshakeReq = Parameters<typeof proxyaddr>[0];

/**
 * Client IP of a handshake, resolved exactly like Express's req.ip (which the REST throttler keys on): proxy-addr with
 * the app's compiled "trust proxy" (TRUST_PROXY, main.ts), so X-Forwarded-For hops are only believed from trusted
 * proxies, counted from the right; a client cannot choose its own key. Not a valid IP: the peer address.
 */
export function clientIp(req: HandshakeReq, trust: TrustFn): string {
  try {
    const ip = proxyaddr(req, trust);
    if (isIP(ip)) return ip;
  } catch {
    // malformed headers: fall back to the peer
  }
  const peer = req.socket?.remoteAddress;
  return peer && isIP(peer) ? peer : "unknown";
}

/**
 * engine.io allowRequest: fixed one-minute window per client IP, in memory. ponytail: per instance and coarse; carrier
 * NAT shares IPs, so the default is generous (WS_HANDSHAKES_PER_MINUTE, default 120); a WAF/proxy limit in front is the
 * real defence against a flood.
 */
export function handshakeLimiter(trust: TrustFn, limit = Number(process.env.WS_HANDSHAKES_PER_MINUTE) || 120, now = Date.now) {
  let window = 0;
  const counts = new Map<string, number>();
  return (req: HandshakeReq, cb: (err: string | null | undefined, ok: boolean) => void) => {
    const minute = Math.floor(now() / 60_000);
    if (minute !== window) {
      window = minute;
      counts.clear();
    }
    const ip = clientIp(req, trust);
    const n = (counts.get(ip) ?? 0) + 1;
    counts.set(ip, n);
    cb(n > limit ? "Too many connections" : null, n <= limit);
  };
}

/**
 * Socket.IO Redis adapter (R6): rooms and broadcasts span every gateway instance (pub/sub on REDIS_URL). Nothing waits
 * for Redis at boot: node-redis queues commands until it connects and reconnects on its own.
 */
export class RedisIoAdapter extends IoAdapter {
  private readonly log = new Logger("RedisIoAdapter");
  private readonly adapter: ReturnType<typeof createAdapter>;

  constructor(
    private readonly nest: INestApplicationContext,
    url = process.env.REDIS_URL ?? "redis://localhost:6380",
  ) {
    super(nest);
    const pub = createClient({ url });
    const sub = pub.duplicate();
    let last = 0;
    for (const c of [pub, sub]) {
      c.on("error", (e: Error) => {
        if (Date.now() - last > 30_000) this.log.error(`Redis: ${e.message}`);
        last = Date.now();
      });
      c.connect().catch(() => undefined);
    }
    this.adapter = createAdapter(pub, sub);
  }

  override createIOServer(port: number, options?: ServerOptions): Server {
    // Before any namespace or auth: Socket.IO messages are small (chat bodies <= 2,000 chars), so 64 KB per message;
    // and at most WS_HANDSHAKES_PER_MINUTE new connections per client IP per gateway instance (T7a m4: unauthenticated
    // engine.io connections cost memory before the namespace middleware refuses them).
    // Express compiles "trust proxy" into this function (never trust when unset).
    const trust = ((this.nest as INestApplication).getHttpAdapter?.().getInstance?.() as { get?(k: string): TrustFn } | undefined)?.get?.("trust proxy fn") ?? (() => false);
    const server = super.createIOServer(port, { ...options, maxHttpBufferSize: 64_000, allowRequest: handshakeLimiter(trust) } as ServerOptions) as Server;
    server.adapter(this.adapter);
    return server;
  }
}
