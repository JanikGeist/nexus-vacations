import {
  airportByIata,
  airportsInCountry,
  nearestAirport,
} from "../../src/destinations/airport-index";

describe("airport-index", () => {
  describe("airportByIata", () => {
    it("finds a real airport", () => {
      const ham = airportByIata("HAM");
      expect(ham?.name).toBe("Hamburg Airport");
      expect(ham?.type).toBe("large_airport");
      expect(ham?.country).toBe("DE");
    });

    it("is case-insensitive", () => {
      expect(airportByIata("ham")?.iata).toBe("HAM");
    });

    it("returns null for an unknown code", () => {
      expect(airportByIata("ZZZ")).toBeNull();
    });
  });

  describe("airportsInCountry", () => {
    it("returns every scheduled-service airport in the country", () => {
      const de = airportsInCountry("DE");
      expect(de.length).toBeGreaterThan(30);
      expect(de.every((a) => a.country === "DE")).toBe(true);
      expect(de.some((a) => a.iata === "HAM")).toBe(true);
      expect(de.some((a) => a.iata === "FRA")).toBe(true);
    });

    it("returns an empty array for a country with no scheduled-service airports at all", () => {
      // Vatican City — a real, known country with no airport of its own.
      expect(airportsInCountry("VA")).toEqual([]);
    });
  });

  describe("nearestAirport", () => {
    it("finds the nearest airport within range", () => {
      const match = nearestAirport(38.7223, -9.1393, 500); // central Lisbon
      expect(match?.airport.iata).toBe("LIS");
      expect(match?.distanceKm).toBeGreaterThan(0);
      expect(match?.distanceKm).toBeLessThan(20);
    });

    it("returns null when nothing is within the radius", () => {
      expect(nearestAirport(30, -40, 50)).toBeNull(); // mid-Atlantic, tiny radius
    });

    it("restricts to the given airport types", () => {
      // A known small airport with nothing large/medium anywhere close.
      const remote = { lat: 0.166667, lng: 173.583333 }; // Aranuka, Kiribati
      expect(
        nearestAirport(remote.lat, remote.lng, 5, ["large_airport"]),
      ).toBeNull();
      expect(
        nearestAirport(remote.lat, remote.lng, 5, ["small_airport"])?.airport
          .iata,
      ).toBe("AAK");
    });
  });
});
