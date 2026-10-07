/**
 * Generates src/destinations/countries.generated.json — country boundary
 * polygons used to resolve a proposal's lat/lng to a country, entirely
 * offline at runtime (no reverse-geocoding API).
 *
 * Source: world-atlas's Natural Earth extract (50m resolution — needed for
 * small island nations, which 110m barely represents) plus world-countries
 * for the UN numeric id -> ISO 3166-1 alpha-2 + name bridge, since the
 * topojson only carries the numeric id.
 *
 * Both packages are devDependencies: this script runs at development time
 * and its output is committed, so nothing in this chain ships at runtime.
 *
 * Run: npm run build:countries
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
// None of these three packages resolve cleanly as ES default imports under
// this project's tsconfig (no esModuleInterop) — world-countries and
// world-atlas are plain data files (module.exports = array/object, no
// `.default`), and topojson-client ships no declarations at all. Shapes are
// documented at https://github.com/topojson/{world-atlas,topojson-client}
// and https://github.com/mledoze/countries.
/* eslint-disable @typescript-eslint/no-require-imports */
const worldCountries = require("world-countries");
const { feature } = require("topojson-client");
const topology = require("world-atlas/countries-50m.json");
/* eslint-enable @typescript-eslint/no-require-imports */

// Geometries in the topojson whose numeric id has no ISO 3166-1 counterpart in
// world-countries — disputed or unpopulated territories. Point-in-polygon
// simply won't match a pin there; the nearest-airport fallback in
// destinations.service.ts covers it (a boundary that isn't a scheduled-service
// airport wouldn't help country resolution anyway). Asserted in
// test/destinations/countries-dataset.spec.ts (via computeCountries() below)
// so a future dataset bump can't silently change this list without a test
// failure.
export const KNOWN_UNMAPPED = new Set([
  "Somaliland",
  "Kosovo",
  "N. Cyprus",
  "Indian Ocean Ter.",
  "Siachen Glacier",
]);

// Coordinates rounded to 4 decimal places (~11m) — far finer than needed for
// country-level point-in-polygon, but keeps the file diffable and avoids
// visibly-lossy simplification.
function round(n: number): number {
  return Math.round(n * 10000) / 10000;
}

function roundRing(ring: number[][]): number[][] {
  return ring.map((point) => [
    round(point[0] as number),
    round(point[1] as number),
  ]);
}

function roundCoordinates(type: string, coordinates: unknown): unknown {
  if (type === "Polygon") {
    return (coordinates as number[][][]).map(roundRing);
  }
  if (type === "MultiPolygon") {
    return (coordinates as number[][][][]).map((polygon) =>
      polygon.map(roundRing),
    );
  }
  throw new Error(`Unexpected geometry type: ${type}`);
}

function bboxOf(
  type: string,
  coordinates: unknown,
): [number, number, number, number] {
  let minLng = Infinity;
  let minLat = Infinity;
  let maxLng = -Infinity;
  let maxLat = -Infinity;
  const rings: number[][][] =
    type === "Polygon"
      ? (coordinates as number[][][])
      : (coordinates as number[][][][]).flat();
  for (const ring of rings) {
    for (const point of ring) {
      const lng = point[0] as number;
      const lat = point[1] as number;
      if (lng < minLng) minLng = lng;
      if (lng > maxLng) maxLng = lng;
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
    }
  }
  return [minLng, minLat, maxLng, maxLat];
}

interface WorldCountry {
  ccn3: string;
  cca2: string;
  name: { common: string };
}

export interface GeneratedCountry {
  code: string;
  name: string;
  type: string;
  bbox: [number, number, number, number];
  coordinates: unknown;
}

/**
 * The pure transform, with no file I/O — separated from main() so
 * test/destinations/countries-dataset.spec.ts can exercise the same topojson
 * -> ISO bridge the committed dataset was built with and assert its
 * `unmapped` list still matches KNOWN_UNMAPPED exactly.
 */
export function computeCountries(): {
  out: GeneratedCountry[];
  unmapped: string[];
} {
  const countries = worldCountries as WorldCountry[];
  const byNumeric = new Map<string, WorldCountry>(
    countries.map((c) => [String(Number(c.ccn3)), c]),
  );

  // world-atlas's Objects type isn't parameterized by key name; the runtime
  // shape (checked once above) always has an "objects.countries" member.
  const objects = (topology as { objects: Record<string, unknown> }).objects;
  const collection = feature(
    topology as never,
    objects["countries"] as never,
  ) as unknown as {
    features: {
      id: string;
      properties: { name: string };
      geometry: { type: string; coordinates: unknown };
    }[];
  };

  const out: GeneratedCountry[] = [];
  const unmapped: string[] = [];

  for (const f of collection.features) {
    const iso = byNumeric.get(String(Number(f.id)));
    if (!iso) {
      unmapped.push(f.properties.name);
      continue;
    }
    const coordinates = roundCoordinates(
      f.geometry.type,
      f.geometry.coordinates,
    );
    out.push({
      code: iso.cca2,
      name: iso.name.common,
      type: f.geometry.type,
      bbox: bboxOf(f.geometry.type, f.geometry.coordinates),
      coordinates,
    });
  }

  out.sort((a, b) => a.code.localeCompare(b.code));
  return { out, unmapped };
}

function main() {
  const { out, unmapped } = computeCountries();

  const unexpectedlyUnmapped = unmapped.filter((n) => !KNOWN_UNMAPPED.has(n));
  if (unexpectedlyUnmapped.length > 0) {
    console.warn(
      `Warning: ${unexpectedlyUnmapped.length} geometries had no ISO match and are ` +
        `not in KNOWN_UNMAPPED — update the allow-list if this is expected: ` +
        unexpectedlyUnmapped.join(", "),
    );
  }

  const outPath = join(
    __dirname,
    "../src/destinations/countries.generated.json",
  );
  writeFileSync(outPath, JSON.stringify(out));
  console.log(
    `Wrote ${out.length} countries (${unmapped.length} unmapped) to ${outPath}`,
  );
}

if (require.main === module) {
  main();
}
