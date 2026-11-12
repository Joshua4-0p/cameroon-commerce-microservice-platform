import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { type MicroserviceOptions, Transport } from "@nestjs/microservices";
import { chat, protoPath } from "@repo/proto";
import { AppModule } from "./app.module";

// Local dev reads the repo-root .env; in containers env comes from compose/orchestrator.
try {
  process.loadEnvFile("../../.env");
} catch {
  // no .env file: running in a container, env is injected
}

async function bootstrap() {
  const url = `0.0.0.0:${process.env.PORT ?? 5005}`;
  const app = await NestFactory.createMicroservice<MicroserviceOptions>(AppModule, {
    transport: Transport.GRPC,
    options: {
      package: chat.CHAT_PACKAGE_NAME,
      protoPath: protoPath("chat"),
      url,
      loader: { keepCase: false, longs: Number, defaults: true, oneofs: true },
    },
  });
  app.enableShutdownHooks();
  await app.listen();
  console.log(`messaging-service gRPC listening on ${url}`);
}

void bootstrap();
