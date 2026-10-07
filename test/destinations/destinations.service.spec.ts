import { DestinationsService } from "../../src/destinations/destinations.service";

// Real coordinates against the real bundled datasets throughout — this
// module's whole point is offline, deterministic geography, so faking the
// data would just be testing the fakes.
const BERLIN = { lat: 52.52, lng: 13.405 };
// Central Lisbon's own coordinate falls just offshore of the simplified 50m
// coastline (see country-index.spec.ts) — deliberately used here so these
// tests also cover DestinationsService.resolveCountry's nearest-airport
// fallback, not just the direct point-in-polygon path.
const LISBON_CENTER = { lat: 38.7223, lng: -9.1393 };
const MID_ATLANTIC = { lat: 30, lng: -40 };
// A real small airport (Los Altos, Guatemala) with a large airport (GUA,
// Guatemala City) 109km away and a *closer* medium airport (RER, 43.6km) —
// exercises "large wins even when a medium is nearer".
const NEAR_SMALL_AIRPORT = { lat: 14.865278, lng: -91.502778 };

describe("DestinationsService", () => {
  let service: DestinationsService;

  beforeEach(() => {
    service = new DestinationsService();
  });

  describe("resolveCountry", () => {
    it("resolves a direct point-in-polygon hit", () => {
      expect(service.resolveCountry(BERLIN.lat, BERLIN.lng)).toEqual({
        code: "DE",
        name: "Germany",
      });
    });

    it("falls back to the nearest airport's country on a coastal miss", () => {
      expect(
        service.resolveCountry(LISBON_CENTER.lat, LISBON_CENTER.lng),
      ).toEqual({ code: "PT", name: "Portugal" });
    });

    it("returns null far from land and airports alike", () => {
      expect(
        service.resolveCountry(MID_ATLANTIC.lat, MID_ATLANTIC.lng),
      ).toBeNull();
    });
  });

  describe("describe", () => {
    it("returns country, destination airport, distance, and search link for a full happy path", () => {
      const info = service.describe("DE", LISBON_CENTER.lat, LISBON_CENTER.lng);

      expect(info.country).toEqual({ code: "PT", name: "Portugal" });
      expect(info.airport).toMatchObject({ iata: "LIS", country: "PT" });
      expect(info.airport?.distanceKm).toBeGreaterThan(0);
      expect(info.airport?.distanceKm).toBeLessThan(20);

      // HHN (Frankfurt-Hahn) is the closest of Germany's large airports to
      // Lisbon among real large-airport candidates — pins the "closest large
      // airport to the destination", not "the country's biggest airport".
      expect(info.measuredFrom?.iata).toBe("HHN");
      expect(info.distanceKm).toBeGreaterThan(1700);
      expect(info.distanceKm).toBeLessThan(1900);

      expect(info.searchUrl).toBe(
        "https://www.skyscanner.de/transport/flights/de/pt/",
      );
    });

    it("omits distance, measuredFrom, and the search link when there is no origin country", () => {
      const info = service.describe(null, LISBON_CENTER.lat, LISBON_CENTER.lng);

      expect(info.country).toEqual({ code: "PT", name: "Portugal" });
      expect(info.airport?.iata).toBe("LIS");
      expect(info.distanceKm).toBeNull();
      expect(info.measuredFrom).toBeNull();
      expect(info.searchUrl).toBeNull();
    });

    it("upgrades a small destination airport to a nearby large one, preferring large over a closer medium", () => {
      const info = service.describe(
        null,
        NEAR_SMALL_AIRPORT.lat,
        NEAR_SMALL_AIRPORT.lng,
      );

      // GUA (large, 109km) is farther than RER (medium, 43.6km), but large
      // wins by design — see DestinationsService.resolveDestinationAirportMatch.
      expect(info.airport?.iata).toBe("GUA");
    });

    it("leaves distance null when the origin country has no large or medium airport", () => {
      // Monaco: a real country whose only scheduled-service airport is a
      // heliport (small_airport) — no large/medium to measure from at all.
      const info = service.describe("MC", LISBON_CENTER.lat, LISBON_CENTER.lng);

      expect(info.distanceKm).toBeNull();
      expect(info.measuredFrom).toBeNull();
      // The destination side is independent of the origin and still resolves.
      expect(info.country).toEqual({ code: "PT", name: "Portugal" });
    });

    it("can still measure a distance to a pin whose own country doesn't resolve", () => {
      // Distance is origin-airport -> raw pin, which doesn't depend on the
      // destination ever resolving to a country or an airport — only the
      // country-to-country search link does.
      const info = service.describe("DE", MID_ATLANTIC.lat, MID_ATLANTIC.lng);

      expect(info.country).toBeNull();
      expect(info.airport).toBeNull();
      expect(info.distanceKm).toBeGreaterThan(0);
      expect(info.measuredFrom).not.toBeNull();
      expect(info.searchUrl).toBeNull(); // no resolved destination country to link to
    });

    it("rounds distances to one decimal place", () => {
      const info = service.describe("DE", LISBON_CENTER.lat, LISBON_CENTER.lng);
      expect(Number.isInteger((info.distanceKm as number) * 10)).toBe(true);
      expect(Number.isInteger((info.airport?.distanceKm as number) * 10)).toBe(
        true,
      );
    });
  });

  describe("listSelectableCountries", () => {
    it("includes countries with scheduled-service airports and excludes those without", () => {
      const codes = service.listSelectableCountries().map((c) => c.code);
      expect(codes).toContain("DE");
      expect(codes).toContain("PT");
      // Vatican City is a real country with zero scheduled-service airports.
      expect(codes).not.toContain("VA");
    });

    it("is sorted by name", () => {
      const names = service.listSelectableCountries().map((c) => c.name);
      const sorted = [...names].sort((a, b) => a.localeCompare(b));
      expect(names).toEqual(sorted);
    });
  });
});

describe("DestinationsService — search URL configuration", () => {
  // The URL template, country-code overrides, and search radii are all
  // module-scope constants read from process.env once at import time (this
  // codebase's established convention — see sharing.client.ts). Verifying a
  // non-default value means changing the env before a fresh import.
  const ORIGINAL_ENV = process.env;

  afterEach(() => {
    process.env = ORIGINAL_ENV;
  });

  it("substitutes a custom template", () => {
    let service!: DestinationsService;
    jest.isolateModules(() => {
      process.env = {
        ...ORIGINAL_ENV,
        FLIGHT_SEARCH_URL_TEMPLATE:
          "https://example.test/search?from={origin}&to={destination}",
      };
      const {
        DestinationsService: FreshService,
        // eslint-disable-next-line @typescript-eslint/no-require-imports
      } = require("../../src/destinations/destinations.service");
      service = new FreshService();
    });

    const info = service.describe("DE", LISBON_CENTER.lat, LISBON_CENTER.lng);
    expect(info.searchUrl).toBe("https://example.test/search?from=de&to=pt");
  });

  it("applies a country-code override (Skyscanner's GB -> uk)", () => {
    let service!: DestinationsService;
    jest.isolateModules(() => {
      process.env = {
        ...ORIGINAL_ENV,
        FLIGHT_SEARCH_COUNTRY_OVERRIDES: "GB:uk",
      };
      const {
        DestinationsService: FreshService,
        // eslint-disable-next-line @typescript-eslint/no-require-imports
      } = require("../../src/destinations/destinations.service");
      service = new FreshService();
    });

    // GB has real scheduled-service airports, so this exercises the override
    // through a genuine origin-measuring-airport lookup, not a stub.
    const info = service.describe("GB", LISBON_CENTER.lat, LISBON_CENTER.lng);
    expect(info.searchUrl).toBe(
      "https://www.skyscanner.de/transport/flights/uk/pt/",
    );
  });
});
