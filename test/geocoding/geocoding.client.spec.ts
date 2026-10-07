import { ServiceUnavailableException } from "@nestjs/common";
import { GeocodingClient } from "../../src/geocoding/geocoding.client";

// Real Photon payloads, kept verbatim so the extent-order assertions below are
// grounded in what the geocoder actually returns rather than in what we assume
// it returns.
const LISBON = {
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      properties: {
        osm_type: "R",
        osm_id: 5400890,
        osm_key: "place",
        osm_value: "city",
        type: "city",
        name: "Lisbon",
        county: "Lisbon",
        country: "Portugal",
        countrycode: "PT",
        extent: [-9.2298356, 38.7967584, -9.0863328, 38.6913994],
      },
      geometry: { type: "Point", coordinates: [-9.1365919, 38.7077507] },
    },
  ],
};

type FetchMock = jest.Mock;

function mockFetchOnce(
  body: unknown,
  init: { ok?: boolean; status?: number } = {},
) {
  (global.fetch as FetchMock).mockResolvedValueOnce({
    ok: init.ok ?? true,
    status: init.status ?? 200,
    json: async () => body,
    text: async () => JSON.stringify(body),
  });
}

function fetchCalls(): number {
  return (global.fetch as FetchMock).mock.calls.length;
}

describe("GeocodingClient", () => {
  const ORIGINAL_ENV = process.env;
  const ORIGINAL_FETCH = global.fetch;

  beforeEach(() => {
    global.fetch = jest.fn();
  });

  afterEach(() => {
    global.fetch = ORIGINAL_FETCH;
    process.env = ORIGINAL_ENV;
    jest.useRealTimers();
  });

  it("maps geometry [lng, lat] and un-mirrors the geocoder's [W, N, E, S] extent", async () => {
    mockFetchOnce(LISBON);
    const [hit] = await new GeocodingClient().search("lisbon");

    expect(hit).toMatchObject({ lat: 38.7077507, lng: -9.1365919 });
    // extent came in as [W=-9.2298, N=38.7968, E=-9.0863, S=38.6914]
    expect(hit?.bbox).toEqual([-9.2298356, 38.6913994, -9.0863328, 38.7967584]);
    const [minLng, minLat, maxLng, maxLat] = hit!.bbox!;
    expect(minLat).toBeLessThan(maxLat);
    expect(minLng).toBeLessThan(maxLng);
  });

  it("builds a context that never repeats the name, and keeps a known country code", async () => {
    mockFetchOnce(LISBON);
    const [hit] = await new GeocodingClient().search("lisbon");

    expect(hit?.name).toBe("Lisbon");
    // Photon gives the city of Lisbon a county also called "Lisbon".
    expect(hit?.context).toBe("Portugal");
    expect(hit?.countryCode).toBe("PT");
    expect(hit?.kind).toBe("city");
  });

  it("names a house-number feature from its street, which carries no name at all", async () => {
    mockFetchOnce({
      features: [
        {
          properties: {
            osm_type: "N",
            osm_id: 1,
            type: "house",
            street: "Rua Augusta",
            housenumber: "24",
            district: "Baixa",
            city: "Lisbon",
            country: "Portugal",
            countrycode: "PT",
          },
          geometry: { coordinates: [-9.1372, 38.7101] },
        },
      ],
    });
    const [hit] = await new GeocodingClient().search("rua augusta 24");

    expect(hit?.name).toBe("Rua Augusta 24");
    expect(hit?.context).toBe("Baixa, Lisbon, Portugal");
  });

  it("keeps the country even when the locality hierarchy is deep", async () => {
    // The country is the most useful disambiguator for a trip planner, so it
    // must survive a place buried under district/city/county/state.
    mockFetchOnce({
      features: [
        {
          properties: {
            osm_type: "R",
            osm_id: 2,
            name: "Cinque Terre",
            city: "Vernazza",
            county: "La Spezia",
            state: "Liguria",
            country: "Italy",
            countrycode: "IT",
          },
          geometry: { coordinates: [9.7133, 44.1222] },
        },
      ],
    });
    const [hit] = await new GeocodingClient().search("cinque terre");
    expect(hit?.context).toBe("Vernazza, La Spezia, Italy");
  });

  it("leaves the context empty for a country, whose name is its own country", async () => {
    mockFetchOnce({
      features: [
        {
          properties: {
            osm_type: "R",
            osm_id: 3,
            name: "Portugal",
            country: "Portugal",
            countrycode: "PT",
            type: "country",
          },
          geometry: { coordinates: [-8.5, 39.6] },
        },
      ],
    });
    const [hit] = await new GeocodingClient().search("portugal");
    expect(hit?.context).toBe("");
  });

  it("drops a whole-globe extent rather than handing it to fitBounds", async () => {
    // Fiji straddles the antimeridian, so Photon widens its box to -180..180.
    mockFetchOnce({
      features: [
        {
          properties: {
            osm_type: "R",
            osm_id: 571747,
            name: "Fiji",
            country: "Fiji",
            countrycode: "FJ",
            type: "country",
            extent: [-180.0, -12.2613866, 180.0, -21.9434274],
          },
          geometry: { coordinates: [179.0122737, -18.1239696] },
        },
      ],
    });
    const [hit] = await new GeocodingClient().search("fiji");

    expect(hit?.bbox).toBeUndefined();
    expect(hit?.lat).toBeCloseTo(-18.1239696);
    expect(hit?.lng).toBeCloseTo(179.0122737);
  });

  it("keeps the city over the county the geocoder returns for the same name", async () => {
    // Verified live: q=lisbon returns the county first, then the city ~30km
    // south. Both caption as "Lisbon — Portugal", so showing both looks broken.
    const county = JSON.parse(JSON.stringify(LISBON.features[0]));
    county.properties.osm_id = 999;
    county.properties.type = "county";
    county.geometry.coordinates = [-9.1436, 38.9952];
    mockFetchOnce({ features: [county, LISBON.features[0]] });

    const results = await new GeocodingClient().search("lisbon");

    expect(results).toHaveLength(1);
    expect(results[0]?.kind).toBe("city");
    expect(results[0]?.lat).toBeCloseTo(38.7077507);
  });

  it("keeps genuinely distinct places that merely share a name", async () => {
    const iowa = JSON.parse(JSON.stringify(LISBON.features[0]));
    iowa.properties.osm_id = 129082;
    iowa.properties.county = "Linn";
    iowa.properties.state = "Iowa";
    iowa.properties.country = "United States";
    iowa.properties.countrycode = "US";
    iowa.geometry.coordinates = [-91.3854913, 41.9211165];
    mockFetchOnce({ features: [LISBON.features[0], iowa] });

    const results = await new GeocodingClient().search("lisbon");

    expect(results.map((r) => r.context)).toEqual([
      "Portugal",
      "Linn, Iowa, United States",
    ]);
  });

  it("over-fetches so deduping cannot leave a short list", async () => {
    mockFetchOnce(LISBON);
    await new GeocodingClient().search("lisbon", 8);

    const url = (global.fetch as FetchMock).mock.calls[0][0] as URL;
    expect(url.searchParams.get("q")).toBe("lisbon");
    expect(url.searchParams.get("limit")).toBe("16");
    expect(url.searchParams.get("lang")).toBe("en");
  });

  it("caps the returned list at the requested limit", async () => {
    mockFetchOnce({
      features: Array.from({ length: 10 }, (_, i) => ({
        properties: { osm_type: "N", osm_id: i, name: `Place ${i}` },
        geometry: { coordinates: [i, i] },
      })),
    });
    expect(await new GeocodingClient().search("place", 3)).toHaveLength(3);
  });

  it("serves a repeated query from cache, then re-fetches once the TTL lapses", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const client = new GeocodingClient();

    mockFetchOnce(LISBON);
    await client.search("Lisbon");
    await client.search("  lisbon  "); // normalised to the same key
    expect(fetchCalls()).toBe(1);

    // Default GEOCODER_CACHE_TTL_MS is 10 minutes.
    jest.setSystemTime(new Date("2026-01-01T00:11:00Z"));
    mockFetchOnce(LISBON);
    await client.search("Lisbon");
    expect(fetchCalls()).toBe(2);
  });

  it("caches an empty result but never caches a failure", async () => {
    const client = new GeocodingClient();

    mockFetchOnce({ features: [] });
    expect(await client.search("zzzzq")).toEqual([]);
    await client.search("zzzzq");
    expect(fetchCalls()).toBe(1);

    mockFetchOnce({ error: "boom" }, { ok: false, status: 502 });
    await expect(client.search("wobble")).rejects.toThrow(
      ServiceUnavailableException,
    );
    mockFetchOnce(LISBON);
    await client.search("wobble"); // retried, not pinned to the error
    expect(fetchCalls()).toBe(3);
  });

  it("reports a transport failure as unavailable rather than as no matches", async () => {
    (global.fetch as FetchMock).mockRejectedValueOnce(
      new Error("TimeoutError: signal timed out"),
    );
    await expect(new GeocodingClient().search("lisbon")).rejects.toThrow(
      ServiceUnavailableException,
    );
  });

  it("evicts the oldest entry once the bounded cache is full", async () => {
    let Fresh!: typeof GeocodingClient;
    jest.isolateModules(() => {
      process.env = { ...ORIGINAL_ENV, GEOCODER_CACHE_MAX: "2" };
      /* eslint-disable @typescript-eslint/no-require-imports -- a fresh copy that re-reads the env */
      ({
        GeocodingClient: Fresh,
      } = require("../../src/geocoding/geocoding.client"));
      /* eslint-enable @typescript-eslint/no-require-imports */
    });
    const client = new Fresh();

    for (const q of ["a1", "b2", "c3"]) {
      mockFetchOnce(LISBON);
      await client.search(q);
    }
    mockFetchOnce(LISBON);
    await client.search("a1"); // evicted -> refetched
    expect(fetchCalls()).toBe(4);
    await client.search("c3"); // still resident
    expect(fetchCalls()).toBe(4);
  });

  it("honours a self-hosted GEOCODER_URL read at import time", async () => {
    let Fresh!: typeof GeocodingClient;
    jest.isolateModules(() => {
      process.env = { ...ORIGINAL_ENV, GEOCODER_URL: "http://photon:2322/api" };
      /* eslint-disable @typescript-eslint/no-require-imports -- a fresh copy that re-reads the env */
      ({
        GeocodingClient: Fresh,
      } = require("../../src/geocoding/geocoding.client"));
      /* eslint-enable @typescript-eslint/no-require-imports */
    });

    mockFetchOnce(LISBON);
    await new Fresh().search("lisbon");
    const url = (global.fetch as FetchMock).mock.calls[0][0] as URL;
    expect(url.origin).toBe("http://photon:2322");
    expect(url.pathname).toBe("/api");
  });
});
