import { Module } from "@nestjs/common";
import { TripsController } from "./trips.controller";
import { TripsService } from "./trips.service";
import { AuthzModule } from "../authz/authz.module";
import { SharingModule } from "../sharing/sharing.module";
import { FlightTimeModule } from "../flight-time/flight-time.module";

@Module({
  imports: [AuthzModule, SharingModule, FlightTimeModule],
  controllers: [TripsController],
  providers: [TripsService],
})
export class TripsModule {}
