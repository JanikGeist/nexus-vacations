/**
 * Generates src/destinations/airports.generated.json — every airport with
 * real scheduled service, used at runtime to resolve a proposal's nearest
 * airport and a trip's departure country's measuring-point airport, entirely
 * offline (no reverse-geocoding or airport-lookup API).
 *
 * Source: airport-data-js, an npm-published mirror of OurAirports
 * (https://ourairports.com/data/, public domain). It ships the full ~80k-row
 * dataset bundled in the package itself — this script never makes a network
 * request. That matters here specifically: OurAirports' own CSV download is
 * unreachable from this environment's egress policy, but the npm registry
 * isn't, so this is what makes the dataset buildable at all without a
 * separate machine.
 *
 * airport-data-js is a devDependency only (11MB, far too heavy for the
 * runtime container) — its output is committed and that's the only trace of
 * it that ships.
 *
 * Run: npm run build:airports
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
// Neither package resolves as an ES default import under this project's
// tsconfig (no esModuleInterop) — see build-countries.ts for the same issue.
/* eslint-disable @typescript-eslint/no-require-imports */
const worldCountries = require("world-countries") as WorldCountry[];
const airportData = require("airport-data-js");
/* eslint-enable @typescript-eslint/no-require-imports */

interface WorldCountry {
  cca2: string;
}

interface RawAirport {
  iata: string;
  country_code: string;
  airport: string;
  latitude: number | string;
  longitude: number | string;
  type: string;
  scheduled_service: string;
}

export interface GeneratedAirport {
  iata: string;
  /** e.g. "Lisbon Portela Airport" — airport-data-js carries no separate
   *  city/municipality field, so this is the only place-name available. */
  name: string;
  country: string;
  type: "large_airport" | "medium_airport" | "small_airport";
  lat: number;
  lng: number;
}

const AIRPORT_TYPES = new Set([
  "large_airport",
  "medium_airport",
  "small_airport",
]);

async function main() {
  const out: GeneratedAirport[] = [];
  const seen = new Set<string>();
  let countriesWithNoData = 0;

  for (const country of worldCountries) {
    const code = country.cca2;
    let rows: RawAirport[];
    try {
      const result = await airportData.getAirportByCountryCode(code);
      rows = Array.isArray(result) ? result : [];
    } catch {
      // airport-data-js throws rather than returning [] when it has no rows
      // at all for a code (e.g. Vatican City) — indistinguishable here from
      // "no scheduled-service airports", which is the outcome we want anyway.
      countriesWithNoData++;
      continue;
    }

    for (const row of rows) {
      const iata = row.iata?.trim().toUpperCase();
      if (!iata || seen.has(iata)) continue;
      if (String(row.scheduled_service).toUpperCase() !== "TRUE") continue;
      if (!AIRPORT_TYPES.has(row.type)) continue; // excludes heliports, closed, etc.

      const lat = Number(row.latitude);
      const lng = Number(row.longitude);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;

      seen.add(iata);
      out.push({
        iata,
        name: row.airport,
        country: row.country_code || code,
        type: row.type as GeneratedAirport["type"],
        lat,
        lng,
      });
    }
  }

  out.sort((a, b) => a.iata.localeCompare(b.iata));

  const outPath = join(
    __dirname,
    "../src/destinations/airports.generated.json",
  );
  writeFileSync(outPath, JSON.stringify(out));
  console.log(
    `Wrote ${out.length} scheduled-service airports (${countriesWithNoData} ` +
      `countries had no airport data at all) to ${outPath}`,
  );
}

void main();
