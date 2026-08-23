import { Module } from "@nestjs/common";
import { PresenceRegistry } from "./presence.registry";
import { TripEventBus } from "./trip-events";
import { LiveService } from "./live.service";

/**
 * A leaf module on purpose: TripsService publishes to the bus, and the SSE
 * controller that consumes it is registered by TripsModule. Nothing here
 * imports trips, so the dependency never becomes a cycle.
 */
@Module({
  providers: [PresenceRegistry, TripEventBus, LiveService],
  exports: [PresenceRegistry, TripEventBus, LiveService],
})
export class LiveModule {}
