import { Module } from "@nestjs/common";
import { TripsController } from "./trips.controller";
import { TripsService } from "./trips.service";
import { AuthzModule } from "../authz/authz.module";
import { SharingModule } from "../sharing/sharing.module";
import { FlightTimeModule } from "../flight-time/flight-time.module";
import { NotificationsModule } from "../notifications/notifications.module";
import { UserModule } from "../user/user.module";

@Module({
  imports: [
    AuthzModule,
    SharingModule,
    FlightTimeModule,
    NotificationsModule,
    UserModule,
  ],
  controllers: [TripsController],
  providers: [TripsService],
})
export class TripsModule {}
