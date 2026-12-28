import { ClientsModule, Transport } from "@nestjs/microservices";
import { grpcClientOptions } from "@repo/observability";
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

/**
 * How responses are decoded into the JSON the gateway returns. `oneofs: false`: with `true`, every proto3 `optional`
 * field that is set also adds a synthetic `"_field": "field"` key (and a real oneof its virtual name, e.g. chat's
 * `event: "message"`). Real oneof members are still decoded and only the set one is present, so a caller tells them
 * apart by key, exactly like the generated types (`ServerEvent.message?`).
 */
export const GRPC_LOADER = { keepCase: false, longs: Number, defaults: true, oneofs: false } as const;

export const GrpcClientsModule = ClientsModule.register(
  services.map(([name, envVar, port]) => ({
    name,
    transport: Transport.GRPC,
    options: {
      package: name,
      protoPath: protoPath(name),
      url: urlOf(envVar, port),
      loader: GRPC_LOADER,
      // grpc-js backs off up to 120 s after a service was down; cap it so a restarted service (and the
      // notification Subscribe stream) is reached again within ~5 s. Plus: correlation id + default deadline on every
      // call, keepalive pings on long-lived streams (@repo/observability).
      ...grpcClientOptions({ "grpc.initial_reconnect_backoff_ms": 500, "grpc.max_reconnect_backoff_ms": 5000 }),
    },
  })),
);
