// Must run before AppModule is imported: .env (gRPC client URLs are read at import time), then tracing when configured.
import "@repo/observability/register";
import "reflect-metadata";

import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { logger, NestLogger } from "@repo/observability";
import helmet from "helmet";
import { AppModule } from "./app.module";
import { accessSecret } from "./auth.guard";
import { accessLog } from "./correlation";
import { RedisIoAdapter } from "./realtime";

async function bootstrap() {
  // Refuse to start without them (runbook §6): a bad JWT key would otherwise 401 every request with readiness green.
  const prodOnly = process.env.NODE_ENV === "production" ? ["REDIS_URL", "S3_BUCKET", "S3_PUBLIC_BASE_URL", "CORS_ORIGIN"] : [];
  const missing = ["JWT_ACCESS_SECRET", ...prodOnly].filter((n) => !process.env[n]);
  if (missing.length) throw new Error(`Missing configuration: ${missing.join(", ")}`);
  accessSecret();
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: new NestLogger() });
  // Behind a reverse proxy (production: Caddy/nginx/a load balancer in front), TRUST_PROXY = its hop count (e.g. 1) so
  // req.ip, rate limits and logs use the client's address from X-Forwarded-For. Unset: no proxy trusted (a client could
  // otherwise spoof the header to dodge rate limits).
  // A number is a hop count (0 = none); anything else goes to Express as is (e.g. "loopback", a CIDR list).
  const trustProxy = process.env.TRUST_PROXY;
  if (trustProxy) app.set("trust proxy", /^\d+$/.test(trustProxy) ? Number(trustProxy) : trustProxy);
  app.use(accessLog);
  app.setGlobalPrefix("api");
  app.use(helmet());
  app.enableCors({ origin: process.env.CORS_ORIGIN?.split(",") ?? "http://localhost:3000", credentials: true });
  app.useWebSocketAdapter(new RedisIoAdapter(app)); // Socket.IO rooms across gateway instances
  app.enableShutdownHooks();
  const port = Number(process.env.GATEWAY_PORT ?? 8080);
  await app.listen(port);
  logger.info(`api-gateway listening on http://localhost:${port}/api`);
}

void bootstrap();
