import { Module } from "@nestjs/common";
import { TripsController } from "./trips.controller";
import { TripsService } from "./trips.service";
import { UserCleanupConsumer } from "./user-cleanup.consumer";
import { ShareRevocationsConsumer } from "./share-revocations.consumer";
import { TripAccessCache } from "./trip-access.cache";
import { SharingModule } from "../sharing/sharing.module";
import { RealtimeModule } from "../realtime/realtime.module";
import { DestinationsModule } from "../destinations/destinations.module";
import { GeocodingModule } from "../geocoding/geocoding.module";
import { NotificationsModule } from "../notifications/notifications.module";
import { UserModule } from "../user/user.module";
import { FilesModule } from "../files/files.module";
import { LinkPreviewModule } from "../link-preview/link-preview.module";
import { LiveModule } from "../live/live.module";
import { LiveController } from "../live/live.controller";

@Module({
  imports: [
    SharingModule,
    RealtimeModule,
    DestinationsModule,
    GeocodingModule,
    NotificationsModule,
    UserModule,
    FilesModule,
    LinkPreviewModule,
    LiveModule,
  ],
  // LiveController lives in src/live/ but is registered here: it needs
  // TripsService for its membership check, while LiveModule stays a leaf that
  // TripsService depends on for publishing.
  controllers: [TripsController, LiveController],
  providers: [
    TripsService,
    TripAccessCache,
    UserCleanupConsumer,
    ShareRevocationsConsumer,
  ],
})
export class TripsModule {}
