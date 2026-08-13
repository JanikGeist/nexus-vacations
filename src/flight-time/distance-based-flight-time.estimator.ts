import { Injectable } from "@nestjs/common";
import {
  FlightTimeEstimator,
  type FlightTimeEstimate,
  type FlightTimeOrigin,
} from "./flight-time-estimator";

// Hamburg Airport (HAM) — chosen as the reference origin for "from Germany".
const ORIGIN: FlightTimeOrigin = {
  code: "HAM",
  name: "Hamburg Airport",
  lat: 53.6304,
  lng: 9.9882,
};

const EARTH_RADIUS_KM = 6371;
// Typical commercial jet block (cruise) speed.
const CRUISE_SPEED_KMH = 800;
// Fixed taxi/takeoff/climb + descent/landing overhead, independent of distance.
const GROUND_OVERHEAD_HOURS = 0.5;

/**
 * Estimates flight duration from great-circle distance alone — no real
 * schedule, airline, or routing data. This is the default (and only, for
 * now) FlightTimeEstimator: free and dependency-free, matching the rest of
 * this stack's no-paid-external-API pattern. Swap in a real flight-search
 * API later by binding a different implementation to the FlightTimeEstimator
 * token in flight-time.module.ts — nothing else needs to change.
 */
@Injectable()
export class DistanceBasedFlightTimeEstimator extends FlightTimeEstimator {
  async estimate(lat: number, lng: number): Promise<FlightTimeEstimate> {
    const distanceKm = haversineKm(ORIGIN.lat, ORIGIN.lng, lat, lng);
    const hours = distanceKm / CRUISE_SPEED_KMH + GROUND_OVERHEAD_HOURS;

    return {
      minutes: Math.round(hours * 60),
      distanceKm: Math.round(distanceKm),
      origin: ORIGIN,
      method: "distance-estimate",
      estimated: true,
      note: `Estimated straight-line flight time from ${ORIGIN.name} (${ORIGIN.code}) — not a real scheduled flight.`,
    };
  }
}

function haversineKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return EARTH_RADIUS_KM * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}
