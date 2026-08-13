import { Module } from "@nestjs/common";
import { FlightTimeEstimator } from "./flight-time-estimator";
import { DistanceBasedFlightTimeEstimator } from "./distance-based-flight-time.estimator";

@Module({
  providers: [
    {
      provide: FlightTimeEstimator,
      useClass: DistanceBasedFlightTimeEstimator,
    },
  ],
  exports: [FlightTimeEstimator],
})
export class FlightTimeModule {}
