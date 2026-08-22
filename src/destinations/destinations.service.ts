import { Injectable } from "@nestjs/common";
import { haversineKm } from "./geo";
import {
  allCountries,
  countryByCode,
  countryForPoint,
  type CountryMatch,
} from "./country-index";
import {
  airportsInCountry,
  nearestAirport,
  type Airport,
  type AirportMatch,
} from "./airport-index";

const MAX_AIRPORT_RADIUS_KM = Number.parseInt(
  process.env["MAX_AIRPORT_RADIUS_KM"] ?? "500",
  10,
);
const AIRPORT_UPGRADE_RADIUS_KM = Number.parseInt(
  process.env["AIRPORT_UPGRADE_RADIUS_KM"] ?? "120",
  10,
);
const SEARCH_URL_TEMPLATE =
  process.env["FLIGHT_SEARCH_URL_TEMPLATE"] ??
  "https://www.skyscanner.de/transport/flights/{origin}/{destination}/";

/**
 * Some search providers don't use plain ISO 3166-1 alpha-2 in their URLs
 * (Skyscanner's UK path segment is "uk", not "gb"). Config rather than code,
 * since this is a per-provider quirk and the template itself is already
 * swappable — format: "GB:uk,XX:yy".
 */
const COUNTRY_OVERRIDES = parseOverrides(
  process.env["FLIGHT_SEARCH_COUNTRY_OVERRIDES"] ?? "GB:uk",
);

function parseOverrides(raw: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const pair of raw.split(",")) {
    const [code, slug] = pair.split(":").map((s) => s.trim());
    if (code && slug) map.set(code.toUpperCase(), slug.toLowerCase());
  }
  return map;
}

function searchSlug(countryCode: string): string {
  return COUNTRY_OVERRIDES.get(countryCode) ?? countryCode.toLowerCase();
}

export interface DestinationAirport {
  iata: string;
  name: string;
  country: string;
  /** Airport → the proposal's actual pin, not the destination country. */
  distanceKm: number;
}

export interface DestinationInfo {
  /** Country the pin falls in. Null only for open ocean or the handful of
   *  boundaries this dataset has no ISO code for. */
  country: CountryMatch | null;
  /** Nearest sizeable airport to the pin — shown even when there's no
   *  departure country set, since "you'll still have N km to go after
   *  landing" doesn't depend on where you're flying from. */
  airport: DestinationAirport | null;
  /** Origin country's nearest major airport -> the pin. Null whenever there
   *  is no effective departure country, or it has no airport we can measure
   *  from. */
  distanceKm: number | null;
  /** Which origin airport distanceKm was measured from, so the number is
   *  explainable rather than a bare figure. */
  measuredFrom: { iata: string; name: string } | null;
  /** Hand-off to an external flight search, country to country. Null unless
   *  both an origin and a resolved destination country are known. */
  searchUrl: string | null;
}

const LARGE: readonly Airport["type"][] = ["large_airport"];
const MEDIUM: readonly Airport["type"][] = ["medium_airport"];

@Injectable()
export class DestinationsService {
  /**
   * Country a coordinate falls in. Point-in-polygon first; if that misses —
   * a beach pin just offshore of a simplified coastline, or a small island
   * the boundary dataset under-represents — falls back to the nearest
   * scheduled-service airport's country. Without this fallback the feature
   * breaks on exactly the destinations a vacation planner tends to pick.
   */
  resolveCountry(lat: number, lng: number): CountryMatch | null {
    const hit = countryForPoint(lat, lng);
    if (hit) return hit;

    const nearest = nearestAirport(lat, lng, MAX_AIRPORT_RADIUS_KM);
    if (!nearest) return null;
    return countryByCode(nearest.airport.country);
  }

  /**
   * The nearest-airport side of a proposal: which real airport you'd land
   * at, and how far that still leaves you from the pin. A naive "nearest"
   * would happily resolve a hillside to a grass strip with two flights a
   * week — so a small_airport result is upgraded to a nearby large/medium
   * one when one exists within AIRPORT_UPGRADE_RADIUS_KM, large preferred
   * over medium regardless of which is marginally closer.
   */
  private resolveDestinationAirportMatch(
    lat: number,
    lng: number,
  ): AirportMatch | null {
    const nearest = nearestAirport(lat, lng, MAX_AIRPORT_RADIUS_KM);
    if (!nearest || nearest.airport.type !== "small_airport") return nearest;

    const large = nearestAirport(lat, lng, AIRPORT_UPGRADE_RADIUS_KM, LARGE);
    if (large) return large;
    const medium = nearestAirport(lat, lng, AIRPORT_UPGRADE_RADIUS_KM, MEDIUM);
    return medium ?? nearest;
  }

  /**
   * The departure side: whichever large airport (falling back to medium if
   * the country has none) in `countryCode` is closest to the destination.
   * Not "the country's biggest airport" — the one that puts you nearest to
   * where you're actually going, since Germany alone spans HAM to MUC.
   */
  private originMeasuringAirport(
    countryCode: string,
    destLat: number,
    destLng: number,
  ): AirportMatch | null {
    const inCountry = airportsInCountry(countryCode);
    const pool =
      inCountry.filter((a) => a.type === "large_airport").length > 0
        ? inCountry.filter((a) => a.type === "large_airport")
        : inCountry.filter((a) => a.type === "medium_airport");
    if (pool.length === 0) return null;

    let best: Airport | null = null;
    let bestKm = Infinity;
    for (const a of pool) {
      const d = haversineKm(destLat, destLng, a.lat, a.lng);
      if (d < bestKm) {
        bestKm = d;
        best = a;
      }
    }
    return best ? { airport: best, distanceKm: bestKm } : null;
  }

  private buildSearchUrl(originCode: string, destCode: string): string {
    return SEARCH_URL_TEMPLATE.replace(
      "{origin}",
      searchSlug(originCode),
    ).replace("{destination}", searchSlug(destCode));
  }

  /**
   * Everything nexus-vacations shows for one proposal. Fully synchronous,
   * zero I/O — every dataset is loaded into memory once at boot, so this is
   * safe to call once per proposal on every trip load (mapProposal in
   * trips.service.ts) with no throttling or latency concern.
   */
  describe(
    originCountryCode: string | null,
    lat: number,
    lng: number,
  ): DestinationInfo {
    const country = this.resolveCountry(lat, lng);

    const destMatch = this.resolveDestinationAirportMatch(lat, lng);
    const airport: DestinationAirport | null = destMatch
      ? {
          iata: destMatch.airport.iata,
          name: destMatch.airport.name,
          country: destMatch.airport.country,
          distanceKm: round1(destMatch.distanceKm),
        }
      : null;

    let distanceKm: number | null = null;
    let measuredFrom: DestinationInfo["measuredFrom"] = null;
    if (originCountryCode) {
      const originMatch = this.originMeasuringAirport(
        originCountryCode,
        lat,
        lng,
      );
      if (originMatch) {
        distanceKm = round1(originMatch.distanceKm);
        measuredFrom = {
          iata: originMatch.airport.iata,
          name: originMatch.airport.name,
        };
      }
    }

    const searchUrl =
      originCountryCode && country
        ? this.buildSearchUrl(originCountryCode, country.code)
        : null;

    return { country, airport, distanceKm, measuredFrom, searchUrl };
  }

  /** Countries with at least one scheduled-service airport — the selectable
   *  set for "departing from", so picking one can never silently produce
   *  distance-less results because the country has no airport at all. */
  listSelectableCountries(): CountryMatch[] {
    return allCountries()
      .filter((c) => airportsInCountry(c.code).length > 0)
      .sort((a, b) => a.name.localeCompare(b.name));
  }
}

function round1(km: number): number {
  return Math.round(km * 10) / 10;
}
