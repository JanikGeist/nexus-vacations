import { Module } from "@nestjs/common";
import { PrismaModule } from "./prisma/prisma.module";
import { AuthzModule } from "./authz/authz.module";
import { SharingModule } from "./sharing/sharing.module";
import { TripsModule } from "./trips/trips.module";
import { HealthController } from "./health/health.controller";

@Module({
  imports: [PrismaModule, AuthzModule, SharingModule, TripsModule],
  controllers: [HealthController],
})
export class AppModule {}
