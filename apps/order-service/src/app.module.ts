import { Module } from "@nestjs/common";
import { PrismaService } from "@repo/service-kit";
import { AddressController } from "./addresses";
import { LocationController } from "./locations";
import { ShippingController } from "./shipping";

@Module({
  controllers: [LocationController, ShippingController, AddressController],
  providers: [PrismaService],
})
export class AppModule {}
