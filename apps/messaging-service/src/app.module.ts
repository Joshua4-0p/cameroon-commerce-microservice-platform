import { Module } from "@nestjs/common";
import { ClientsModule, Transport } from "@nestjs/microservices";
import { type ProtoName, protoPath } from "@repo/proto";
import { PrismaService } from "@repo/service-kit";
import { ChatController } from "./chat";
import { ChatHub } from "./hub";

// product (product context), order (the customer's own order as context), auth (customer name, assignee check).
// Async so the URLs are read after .env loads.
const client = (name: ProtoName, envVar: string, port: number) => ({
  name,
  useFactory: () => ({
    transport: Transport.GRPC as const,
    options: {
      package: name,
      protoPath: protoPath(name),
      url: process.env[envVar] ?? `localhost:${port}`,
      loader: { keepCase: false, longs: Number, defaults: true, oneofs: false },
    },
  }),
});

@Module({
  imports: [ClientsModule.registerAsync([client("product", "PRODUCT_SERVICE_URL", 5002), client("order", "ORDER_SERVICE_URL", 5003), client("auth", "AUTH_SERVICE_URL", 5001)])],
  controllers: [ChatController],
  providers: [PrismaService, ChatHub],
})
export class AppModule {}
