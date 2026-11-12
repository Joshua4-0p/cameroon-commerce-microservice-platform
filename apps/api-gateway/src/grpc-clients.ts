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

const urlOf = (envVar: string, port: number) => process.env[envVar] ?? `localhost:${port}`;

/** "MESSAGING_SERVICE_URL" -> { "messaging-service": "localhost:5005" } */
export const serviceUrls = (): Record<string, string> =>
  Object.fromEntries(
    services.map(([, envVar, port]) => [envVar.replace(/_URL$/, "").toLowerCase().replace("_", "-"), urlOf(envVar, port)]),
  );

export const GrpcClientsModule = ClientsModule.register(
  services.map(([name, envVar, port]) => ({
    name,
    transport: Transport.GRPC,
    options: {
      package: name,
      protoPath: protoPath(name),
      url: urlOf(envVar, port),
      loader: { keepCase: false, longs: Number, defaults: true, oneofs: true },
    },
  })),
);
