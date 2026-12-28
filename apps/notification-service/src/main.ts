import "@repo/observability/register"; // first: .env, then tracing (when configured) before anything else loads
import "reflect-metadata";
import { startGrpcService } from "@repo/service-kit";
import { AppModule } from "./app.module";

void startGrpcService(AppModule, "notification", 5006);
