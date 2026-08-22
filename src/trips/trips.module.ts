import { Module } from "@nestjs/common";
import { TripsController } from "./trips.controller";
import { TripsService } from "./trips.service";
import { AuthzModule } from "../authz/authz.module";
import { SharingModule } from "../sharing/sharing.module";
import { DestinationsModule } from "../destinations/destinations.module";
import { NotificationsModule } from "../notifications/notifications.module";
import { UserModule } from "../user/user.module";

@Module({
  imports: [
    AuthzModule,
    SharingModule,
    DestinationsModule,
    NotificationsModule,
    UserModule,
  ],
  controllers: [TripsController],
  providers: [TripsService],
})
export class TripsModule {}
