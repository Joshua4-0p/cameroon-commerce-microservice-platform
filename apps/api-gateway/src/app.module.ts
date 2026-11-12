import { Module } from "@nestjs/common";
import { CatalogController } from "./catalog.controller";
import { GrpcClientsModule } from "./grpc-clients";
import { HealthController } from "./health.controller";

@Module({
  imports: [GrpcClientsModule],
  controllers: [HealthController, CatalogController],
})
export class AppModule {}
