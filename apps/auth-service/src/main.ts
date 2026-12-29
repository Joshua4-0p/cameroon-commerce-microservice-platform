import "@repo/observability/register"; // first: .env, then tracing (when configured) before anything else loads
import "reflect-metadata";
import { requireEnv, startGrpcService } from "@repo/service-kit";
import { AppModule } from "./app.module";
import { accessSecret } from "./crypto";

requireEnv(["DATABASE_URL", "JWT_ACCESS_SECRET"]); // refuse to start without them (runbook §6)
accessSecret(); // production: 32+ chars, not the .env.example placeholder
void startGrpcService(AppModule, "auth", 5001);
