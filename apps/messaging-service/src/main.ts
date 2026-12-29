import "@repo/observability/register"; // first: .env, then tracing (when configured) before anything else loads
import "reflect-metadata";
import { requireEnv, startGrpcService } from "@repo/service-kit";
import { AppModule } from "./app.module";

requireEnv(["DATABASE_URL"], ["REDIS_URL"]); // refuse to start without them (runbook §6)
void startGrpcService(AppModule, "chat", 5005);
