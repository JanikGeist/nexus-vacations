import { Module } from "@nestjs/common";
import { PrismaModule } from "./prisma/prisma.module";
import { PrismaService } from "./prisma/prisma.service";
import { AuthzModule } from "@nexusofconstructs/authz";
import {
  MessagingModule,
  prismaIdempotencyStore,
  prismaOutboxStore,
} from "@nexusofconstructs/messaging";
import type { Prisma } from "@prisma/client";
import { SharingModule } from "./sharing/sharing.module";
import { TripsModule } from "./trips/trips.module";
import { HealthController } from "./health/health.controller";

@Module({
  imports: [
    PrismaModule,
    AuthzModule.forRoot({
      serviceName: "nexus-vacations",
      callsServices: true,
    }),
    MessagingModule.forRoot({
      serviceName: "vacations",
      outbox: {
        inject: [PrismaService],
        useFactory: (prisma: PrismaService) =>
          prismaOutboxStore<Prisma.TransactionClient>(prisma),
      },
      idempotency: {
        inject: [PrismaService],
        useFactory: (prisma: PrismaService) =>
          prismaIdempotencyStore<Prisma.TransactionClient>(prisma),
      },
    }),
    SharingModule,
    TripsModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
