import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from "@nestjs/common";
import { isKnownCountryCode } from "../destinations/country-index";

const GEOCODER_URL =
  process.env["GEOCODER_URL"] ?? "https://photon.komoot.io/api";
const REQUEST_TIMEOUT_MS = Number.parseInt(
  process.env["GEOCODER_TIMEOUT_MS"] ?? "5000",
  10,
);
const DEFAULT_LIMIT = Number.parseInt(process.env["GEOCODER_LIMIT"] ?? "8", 10);
const LANG = process.env["GEOCODER_LANG"] ?? "en";
// Sent so the geocoder's operators can identify — and contact rather than
// silently block — this client.
const USER_AGENT = process.env["GEOCODER_USER_AGENT"] ?? "nexus-vacations";
const CACHE_TTL_MS = Number.parseInt(
  process.env["GEOCODER_CACHE_TTL_MS"] ?? "600000",
  10,
);
const CACHE_MAX = Number.parseInt(
  process.env["GEOCODER_CACHE_MAX"] ?? "500",
  10,
);

/** A bounding box in `[minLng, minLat, maxLng, maxLat]` order. */
export type Bbox = [number, number, number, number];

/**
 * One place suggestion, in this service's own shape — deliberately not the
 * geocoder's. Callers never see a Photon payload, which is what keeps the
 * provider swappable behind GEOCODER_URL.
 */
export interface PlaceResult {
  /** Stable key for list rendering; derived from the OSM type + id. */
  id: string;
  /** The place itself, e.g. "Lisbon". */
  name: string;
  /** Human subtitle placing it, e.g. "Portugal" or "Linn, Iowa, United States". */
  context: string;
  lat: number;
  lng: number;
  /** Present for areas (cities, regions), absent for point features. */
  bbox?: Bbox;
  /** ISO 3166-1 alpha-2, only when it is a code this service also knows. */
  countryCode?: string;
  /** Coarse feature class, e.g. "city", "street". */
  kind?: string;
}

interface PhotonProperties {
  osm_type?: string;
  osm_id?: number;
  osm_value?: string;
  type?: string;
  name?: string;
  country?: string;
  countrycode?: string;
  state?: string;
  county?: string;
  city?: string;
  district?: string;
  postcode?: string;
  street?: string;
  housenumber?: string;
  /**
   * [minLng, maxLat, maxLng, minLat] — west, north, east, south.
   * NOT bbox order. See toBbox().
   */
  extent?: number[];
}

interface PhotonFeature {
  properties?: PhotonProperties;
  geometry?: { coordinates?: number[] };
}

interface PhotonResponse {
  features?: PhotonFeature[];
}

/**
 * Widest longitude span we will still hand to a map's fitBounds. Photon reports
 * countries that straddle the antimeridian (Fiji, Kiribati, Russia) as spanning
 * the entire globe, -180..180 — technically true, useless to zoom to. Dropping
 * the box makes the caller fall back to flying to the point instead.
 */
const MAX_USEFUL_LNG_SPAN = 120;

/**
 * Which feature wins when two results would render identically. Photon returns
 * both the administrative county and the city for a place like Lisbon, ~30km
 * apart but captioned the same, so one has to go — and the settlement is what
 * someone planning a trip means by the name.
 */
const KIND_RANK: Record<string, number> = {
  city: 5,
  district: 4,
  locality: 3,
  county: 2,
  state: 1,
  country: 1,
};

function kindRank(kind: string | undefined): number {
  return kind ? (KIND_RANK[kind] ?? 0) : 0;
}

/**
 * How many locality parts ("Baixa, Lisbon") to keep before the country. The
 * country is always appended on top of these — for a trip planner it is the
 * single most useful disambiguator, and a plain cap would drop it exactly when
 * the place has a deep administrative hierarchy ("Cinque Terre — Vernazza, La
 * Spezia, Liguria" leaves you guessing at the country).
 */
const MAX_LOCALITY_PARTS = 2;

/**
 * Photon reports a feature's box as an Elasticsearch envelope — top-left then
 * bottom-right, i.e. [west, north, east, south] — while its own `bbox` *request*
 * parameter takes the conventional [west, south, east, north]. Getting this
 * backwards mirrors every box across the equator, which fitBounds accepts
 * without complaint and simply zooms to the wrong place, so the conversion
 * lives in exactly one place and sorts defensively rather than trusting the
 * documented order.
 */
function toBbox(extent: number[] | undefined): Bbox | undefined {
  if (!extent || extent.length !== 4) return undefined;
  const [west, north, east, south] = extent;
  if (
    typeof west !== "number" ||
    typeof north !== "number" ||
    typeof east !== "number" ||
    typeof south !== "number" ||
    !Number.isFinite(west) ||
    !Number.isFinite(north) ||
    !Number.isFinite(east) ||
    !Number.isFinite(south)
  ) {
    return undefined;
  }
  const minLng = Math.min(west, east);
  const maxLng = Math.max(west, east);
  const minLat = Math.min(north, south);
  const maxLat = Math.max(north, south);
  if (maxLng - minLng > MAX_USEFUL_LNG_SPAN) return undefined;
  return [minLng, minLat, maxLng, maxLat];
}

/**
 * House-number results carry no `name` at all — just `street` + `housenumber` —
 * so a bare `properties.name` would silently drop them from the list.
 */
function pickName(p: PhotonProperties): string {
  if (p.name) return p.name;
  if (p.street) {
    return [p.street, p.housenumber].filter(Boolean).join(" ");
  }
  return p.city ?? p.county ?? p.state ?? p.country ?? p.postcode ?? "";
}

/**
 * Specific -> general, skipping anything that repeats the name. Without the
 * skip the commonest case reads "Lisbon — Lisbon, Portugal", because Photon
 * gives the city of Lisbon a county also called Lisbon.
 */
function buildContext(p: PhotonProperties, name: string): string {
  const seen = new Set<string>([name.toLowerCase()]);
  const parts: string[] = [];
  for (const value of [p.district, p.city, p.county, p.state]) {
    if (!value) continue;
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    parts.push(value);
    if (parts.length === MAX_LOCALITY_PARTS) break;
  }
  if (p.country && !seen.has(p.country.toLowerCase())) parts.push(p.country);
  return parts.join(", ");
}

interface CacheEntry {
  expiresAt: number;
  value: PlaceResult[];
}

/**
 * Bounded TTL cache, hand-rolled because this service takes no cache
 * dependency and does not want one for ~40 lines of behaviour.
 *
 * It exists to be a good citizen of a free community geocoder: it is shared
 * across every user and browser tab, so the same query typed by three people
 * reaches the geocoder once. No timers — entries are reclaimed lazily on read
 * and by size pressure on write, so nothing keeps the event loop (or a Jest
 * worker) alive.
 */
class TtlCache {
  private readonly entries = new Map<string, CacheEntry>();

  get(key: string): PlaceResult[] | undefined {
    const hit = this.entries.get(key);
    if (!hit) return undefined;
    if (hit.expiresAt <= Date.now()) {
      this.entries.delete(key);
      return undefined;
    }
    return hit.value;
  }

  set(key: string, value: PlaceResult[]): void {
    // delete-then-set so a refreshed key moves to the back of the eviction queue
    this.entries.delete(key);
    this.entries.set(key, { expiresAt: Date.now() + CACHE_TTL_MS, value });
    while (this.entries.size > CACHE_MAX) {
      // Map iterates in insertion order, so the first key is the oldest write.
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }
}

function cacheKey(q: string, limit: number): string {
  return `${limit}|${q.trim().toLowerCase().replace(/\s+/g, " ")}`;
}

/**
 * Type-ahead place search, proxied to Photon (photon.komoot.io by default).
 *
 * This is the only part of nexus-vacations that talks to the outside world —
 * the per-proposal destination info in src/destinations/ is deliberately
 * offline and synchronous, and must stay that way.
 */
@Injectable()
export class GeocodingClient {
  private readonly logger = new Logger(GeocodingClient.name);
  private readonly cache = new TtlCache();

  async search(q: string, limit = DEFAULT_LIMIT): Promise<PlaceResult[]> {
    const key = cacheKey(q, limit);
    const cached = this.cache.get(key);
    if (cached) return cached;

    const url = new URL(GEOCODER_URL);
    url.searchParams.set("q", q);
    // Over-fetch: dedupe below can collapse several features into one, and a
    // short list after deduping looks like a bad geocoder rather than a cap.
    url.searchParams.set("limit", String(Math.min(limit * 2, 20)));
    url.searchParams.set("lang", LANG);

    let body: PhotonResponse;
    try {
      const res = await fetch(url, {
        headers: { accept: "application/json", "user-agent": USER_AGENT },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!res.ok) {
        const text = await res.text().catch(() => "");
        throw new Error(
          `geocoder responded ${res.status}: ${text.slice(0, 200)}`,
        );
      }
      body = (await res.json()) as PhotonResponse;
    } catch (err: unknown) {
      // Returning [] here would assert "there is no such place" when the truth
      // is "search is down" — the one distinction the search UI has to make.
      // Unlike the best-effort notification fan-out, this result IS the
      // response, so failing loudly is the honest option.
      this.logger.warn(
        `Place search failed for "${q.slice(0, 60)}": ${String(err)}`,
      );
      throw new ServiceUnavailableException(
        "Place search is temporarily unavailable",
      );
    }

    const results = toResults(body, limit);
    // Empty results are cached too: type-ahead produces the same dead prefixes
    // constantly and "no match" is a stable answer. Failures are never cached —
    // a timeout is transient, and pinning it would turn one blip into a
    // cache-lifetime outage.
    this.cache.set(key, results);
    return results;
  }
}

function toResults(body: PhotonResponse, limit: number): PlaceResult[] {
  const out: PlaceResult[] = [];
  const seenAt = new Map<string, number>();

  for (const feature of body.features ?? []) {
    const p = feature.properties ?? {};
    const coords = feature.geometry?.coordinates;
    if (!coords || coords.length < 2) continue;
    // GeoJSON is [lng, lat]; this service is { lat, lng }.
    const [lng, lat] = coords;
    if (
      typeof lat !== "number" ||
      typeof lng !== "number" ||
      !Number.isFinite(lat) ||
      !Number.isFinite(lng)
    ) {
      continue;
    }

    const name = pickName(p);
    if (!name) continue;
    const context = buildContext(p, name);

    const bbox = toBbox(p.extent);
    const countryCode = p.countrycode?.toUpperCase();
    const candidate: PlaceResult = {
      id: `${p.osm_type ?? "?"}${p.osm_id ?? out.length}`,
      name,
      context,
      lat,
      lng,
      ...(bbox ? { bbox } : {}),
      ...(countryCode && isKnownCountryCode(countryCode)
        ? { countryCode }
        : {}),
      ...(p.type ? { kind: p.type } : {}),
    };

    // Dedupe on what the user actually sees. Two rows both reading "Lisbon —
    // Portugal" look like a bug however far apart their coordinates are, and
    // Photon reliably returns exactly that pair (the county and the city).
    // Keep whichever better answers the name; on a tie keep Photon's order,
    // which ranks well on its own (Lisbon, PT above the four US Lisbons).
    const key = `${name.toLowerCase()}|${context.toLowerCase()}`;
    const existingAt = seenAt.get(key);
    if (existingAt !== undefined) {
      const existing = out[existingAt]!;
      if (kindRank(candidate.kind) > kindRank(existing.kind)) {
        out[existingAt] = candidate;
      }
      continue;
    }

    seenAt.set(key, out.length);
    out.push(candidate);
    if (out.length === limit) break;
  }
  return out;
}
