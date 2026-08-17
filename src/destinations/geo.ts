const EARTH_RADIUS_KM = 6371;

/** Great-circle (straight-line) distance — not a driving or flying route. */
export function haversineKm(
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

export function bboxContains(
  bbox: [number, number, number, number],
  lng: number,
  lat: number,
): boolean {
  const [minLng, minLat, maxLng, maxLat] = bbox;
  return lng >= minLng && lng <= maxLng && lat >= minLat && lat <= maxLat;
}

/**
 * Standard ray-casting point-in-ring test. Correctly handles polygons with
 * holes when called once per ring (exterior and interior alike) and the
 * results are XORed together — see pointInRings below — which is the usual
 * way this is implemented (e.g. Leaflet's L.PolyUtil, mapbox's
 * point-in-polygon-hao): a hole is just another ring, and even-odd crossing
 * parity across all of a polygon's rings naturally subtracts it.
 */
function pointInRing(lng: number, lat: number, ring: number[][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const pi = ring[i] as number[];
    const pj = ring[j] as number[];
    const xi = pi[0] as number;
    const yi = pi[1] as number;
    const xj = pj[0] as number;
    const yj = pj[1] as number;
    const crosses =
      yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi;
    if (crosses) inside = !inside;
  }
  return inside;
}

/** One polygon: an exterior ring plus zero or more hole rings. */
function pointInRings(lng: number, lat: number, rings: number[][][]): boolean {
  let inside = false;
  for (const ring of rings) {
    if (pointInRing(lng, lat, ring)) inside = !inside;
  }
  return inside;
}

/**
 * Tests a point against a GeoJSON-shaped Polygon or MultiPolygon geometry
 * (coordinates only — no CRS handling needed, everything here is WGS84).
 * A MultiPolygon's parts are disjoint by construction, so membership is an
 * OR across parts rather than an XOR.
 */
export function pointInGeometry(
  lng: number,
  lat: number,
  type: string,
  coordinates: unknown,
): boolean {
  if (type === "Polygon") {
    return pointInRings(lng, lat, coordinates as number[][][]);
  }
  if (type === "MultiPolygon") {
    return (coordinates as number[][][][]).some((polygon) =>
      pointInRings(lng, lat, polygon),
    );
  }
  return false;
}
