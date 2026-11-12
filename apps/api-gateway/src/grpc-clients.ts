import { ClientsModule, Transport } from "@nestjs/microservices";
import { type ProtoName, protoPath } from "@repo/proto";

// Injection token = proto package name, e.g. @Inject("product") client: ClientGrpc
const services: [ProtoName, string, number][] = [
  ["auth", "AUTH_SERVICE_URL", 5001],
  ["product", "PRODUCT_SERVICE_URL", 5002],
  ["order", "ORDER_SERVICE_URL", 5003],
  ["payment", "PAYMENT_SERVICE_URL", 5004],
  ["chat", "MESSAGING_SERVICE_URL", 5005],
  ["notification", "NOTIFICATION_SERVICE_URL", 5006],
];

export const GrpcClientsModule = ClientsModule.register(
  services.map(([name, envVar, port]) => ({
    name,
    transport: Transport.GRPC,
    options: {
      package: name,
      protoPath: protoPath(name),
      url: process.env[envVar] ?? `localhost:${port}`,
      loader: { keepCase: false, longs: Number, defaults: true, oneofs: true },
    },
  })),
);
