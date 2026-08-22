export interface FlightTimeOrigin {
  code: string;
  name: string;
  lat: number;
  lng: number;
}

export interface FlightTimeEstimate {
  minutes: number;
  distanceKm: number;
  origin: FlightTimeOrigin;
  /** "distance-estimate" today; a future provider-backed estimator would report e.g. "flight-search-api". */
  method: string;
  /** Always true today — no implementation currently sources real scheduled-flight data. */
  estimated: boolean;
  note: string;
}

/**
 * Abstract so the estimation strategy can be swapped (e.g. for a real
 * flight-search API) via DI without touching TripsService — see
 * flight-time.module.ts's provider binding.
 */
export abstract class FlightTimeEstimator {
  abstract estimate(lat: number, lng: number): Promise<FlightTimeEstimate>;
}
