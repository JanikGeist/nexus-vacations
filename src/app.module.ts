import { Module } from "@nestjs/common";
import { PrismaModule } from "./prisma/prisma.module";
import { PrismaService } from "./prisma/prisma.service";
import { AuthzModule } from "@janikgeist/nexus-authz";
import {
  MessagingModule,
  prismaOutboxStore,
} from "@janikgeist/nexus-messaging";
import type { Prisma } from "@prisma/client";
import { SharingModule } from "./sharing/sharing.module";
import { TripsModule } from "./trips/trips.module";
import { HealthController } from "./health/health.controller";

@Module({
  imports: [
    PrismaModule,
    AuthzModule.forRoot({ serviceName: "nexus-vacations" }),
    MessagingModule.forRoot({
      serviceName: "vacations",
      outbox: {
        inject: [PrismaService],
        useFactory: (prisma: PrismaService) =>
          prismaOutboxStore<Prisma.TransactionClient>(
            (tx) => (tx ?? prisma).outboxMessage,
          ),
      },
    }),
    SharingModule,
    TripsModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
