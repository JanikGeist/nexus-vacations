import { Module } from "@nestjs/common";
import { TripsController } from "./trips.controller";
import { TripsService } from "./trips.service";
import { AuthzModule } from "../authz/authz.module";
import { SharingModule } from "../sharing/sharing.module";

@Module({
  imports: [AuthzModule, SharingModule],
  controllers: [TripsController],
  providers: [TripsService],
})
export class TripsModule {}
