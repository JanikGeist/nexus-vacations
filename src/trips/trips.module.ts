import { Module } from "@nestjs/common";
import { TripsController } from "./trips.controller";
import { TripsService } from "./trips.service";
import { AuthzModule } from "../authz/authz.module";
import { SharingModule } from "../sharing/sharing.module";
import { DestinationsModule } from "../destinations/destinations.module";
import { GeocodingModule } from "../geocoding/geocoding.module";
import { NotificationsModule } from "../notifications/notifications.module";
import { UserModule } from "../user/user.module";
import { FilesModule } from "../files/files.module";
import { LinkPreviewModule } from "../link-preview/link-preview.module";

@Module({
  imports: [
    AuthzModule,
    SharingModule,
    DestinationsModule,
    GeocodingModule,
    NotificationsModule,
    UserModule,
    FilesModule,
    LinkPreviewModule,
  ],
  controllers: [TripsController],
  providers: [TripsService],
})
export class TripsModule {}
