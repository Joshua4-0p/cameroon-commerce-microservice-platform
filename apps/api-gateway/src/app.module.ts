import { Module } from "@nestjs/common";
import { APP_FILTER } from "@nestjs/core";
import { CatalogController } from "./catalog.controller";
import { GrpcClientsModule } from "./grpc-clients";
import { GrpcExceptionFilter } from "./grpc-exception.filter";
import { HealthController } from "./health.controller";

@Module({
  imports: [GrpcClientsModule],
  controllers: [HealthController, CatalogController],
  providers: [{ provide: APP_FILTER, useClass: GrpcExceptionFilter }],
})
export class AppModule {}
