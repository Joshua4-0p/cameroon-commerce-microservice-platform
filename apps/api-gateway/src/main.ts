import "reflect-metadata";

// Must run before AppModule is imported: gRPC client URLs are read from env at import time.
try {
  process.loadEnvFile("../../.env");
} catch {
  // no .env file: running in a container, env is injected
}

import { NestFactory } from "@nestjs/core";
import helmet from "helmet";
import { AppModule } from "./app.module";
import { RedisIoAdapter } from "./realtime";

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  app.setGlobalPrefix("api");
  app.use(helmet());
  app.enableCors({ origin: process.env.CORS_ORIGIN?.split(",") ?? "http://localhost:3000", credentials: true });
  app.useWebSocketAdapter(new RedisIoAdapter(app)); // Socket.IO rooms across gateway instances
  app.enableShutdownHooks();
  const port = Number(process.env.GATEWAY_PORT ?? 8080);
  await app.listen(port);
  console.log(`api-gateway listening on http://localhost:${port}/api`);
}

void bootstrap();
