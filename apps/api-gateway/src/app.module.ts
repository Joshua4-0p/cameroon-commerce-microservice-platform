import { Module } from "@nestjs/common";
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from "@nestjs/core";
import { ThrottlerModule } from "@nestjs/throttler";
import { AdminAuditController, AdminClients, AdminCustomersController, AdminDashboardController, AdminOrdersController } from "./admin.controller";
import { AuthController, ProfileController, StaffController } from "./auth.controller";
import { AuthGuard } from "./auth.guard";
import { ChatSockets, MyConversationsController, SupportInboxController } from "./chat";
import { AdminCatalogController, CatalogController } from "./catalog.controller";
import { CorrelationInterceptor } from "./correlation";
import { GrpcClientsModule } from "./grpc-clients";
import { GrpcExceptionFilter } from "./grpc-exception.filter";
import { HealthController } from "./health.controller";
import { NotificationsController } from "./notifications.controller";
import { AdminInventoryController } from "./inventory.controller";
import { CartController, OrdersController } from "./orders.controller";
import { PaymentsController } from "./payments.controller";
import { AdminSockets, MeSockets, PushRelay } from "./realtime";
import { AddressBookController, AdminShippingController, LocationsController } from "./shipping.controller";
import { RedisThrottlerStorage } from "./throttler-redis.storage";

@Module({
  imports: [
    GrpcClientsModule,
    // Applied only where ThrottlerGuard is used (auth routes). Counters live in Redis so every gateway replica shares them.
    // ponytail: keyed by client IP; behind a proxy set Express "trust proxy" so it is the real IP.
    ThrottlerModule.forRoot({
      throttlers: [{ ttl: 60_000, limit: 20 }],
      storage: new RedisThrottlerStorage(process.env.REDIS_URL ?? "redis://localhost:6380"),
    }),
  ],
  controllers: [
    HealthController,
    CatalogController,
    AdminCatalogController,
    AdminInventoryController,
    LocationsController,
    AddressBookController,
    AdminShippingController,
    CartController,
    OrdersController,
    PaymentsController,
    AuthController,
    StaffController,
    ProfileController,
    NotificationsController,
    MyConversationsController,
    SupportInboxController,
    AdminOrdersController,
    AdminCustomersController,
    AdminDashboardController,
    AdminAuditController,
  ],
  providers: [
    AdminClients,
    // Socket.IO /admin and /me, fed by notification-service's Subscribe stream.
    AdminSockets,
    MeSockets,
    PushRelay,
    // Socket.IO /chat: one messaging-service Connect stream per socket.
    ChatSockets,
    { provide: APP_FILTER, useClass: GrpcExceptionFilter },
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_INTERCEPTOR, useClass: CorrelationInterceptor },
  ],
})
export class AppModule {}
