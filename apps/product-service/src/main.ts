import "reflect-metadata";
import { startGrpcService } from "@repo/service-kit";
import { AppModule } from "./app.module";

void startGrpcService(AppModule, "product", 5002);
