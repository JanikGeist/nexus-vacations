import {
  KNOWN_COUNTRY_CODES,
  allCountries,
  countryByCode,
  countryForPoint,
  isKnownCountryCode,
} from "../../src/destinations/country-index";

describe("country-index", () => {
  it("loads the full generated dataset", () => {
    expect(KNOWN_COUNTRY_CODES.length).toBeGreaterThan(200);
    expect(allCountries().length).toBe(KNOWN_COUNTRY_CODES.length);
    expect(KNOWN_COUNTRY_CODES).toContain("DE");
    expect(KNOWN_COUNTRY_CODES).toContain("PT");
  });

  describe("isKnownCountryCode / countryByCode", () => {
    it("recognises a real code", () => {
      expect(isKnownCountryCode("DE")).toBe(true);
      expect(countryByCode("DE")).toEqual({ code: "DE", name: "Germany" });
    });

    it("rejects an unknown code", () => {
      expect(isKnownCountryCode("ZZ")).toBe(false);
      expect(countryByCode("ZZ")).toBeNull();
    });
  });

  describe("countryForPoint", () => {
    it("resolves a mainland European capital", () => {
      expect(countryForPoint(52.52, 13.405)).toEqual({
        code: "DE",
        name: "Germany",
      }); // Berlin
    });

    it("resolves an inland point in a different country entirely from a neighbour", () => {
      expect(countryForPoint(38.5667, -7.9)).toEqual({
        code: "PT",
        name: "Portugal",
      }); // Évora, well clear of the Spanish border
      expect(countryForPoint(40.4168, -3.7038)).toEqual({
        code: "ES",
        name: "Spain",
      }); // Madrid
    });

    it("resolves a small island nation despite the simplified 50m boundary", () => {
      expect(countryForPoint(35.9375, 14.3754)).toEqual({
        code: "MT",
        name: "Malta",
      });
    });

    it("returns null for open ocean", () => {
      expect(countryForPoint(30, -40)).toBeNull(); // mid-Atlantic
    });

    it("returns null for a coastal point that falls just offshore of the simplified coastline", () => {
      // This is the exact case DestinationsService.resolveCountry's
      // nearest-airport fallback exists for — central Lisbon's own
      // coordinate misses the boundary at 50m resolution.
      expect(countryForPoint(38.7223, -9.1393)).toBeNull();
    });
  });
});
