import { Module } from "@nestjs/common";
import { PrismaModule } from "./prisma/prisma.module";
import { AuthzModule } from "@janikgeist/nexus-authz";
import { SharingModule } from "./sharing/sharing.module";
import { TripsModule } from "./trips/trips.module";
import { HealthController } from "./health/health.controller";

@Module({
  imports: [
    PrismaModule,
    AuthzModule.forRoot({ serviceName: "nexus-vacations" }),
    SharingModule,
    TripsModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
