import { safeFetch } from "../safe-fetch";
import {
  DEADLINE_MS,
  MAX_HTML_BYTES,
  TIMEOUT_MS,
  USER_AGENT,
} from "../link-preview.config";
import { collapse } from "./html-meta";
import type { PreviewData, Resolver } from "./resolver";

const HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
]);

/** youtu.be puts the video id straight in the path, so any path will do. */
const SHORT_HOSTS = new Set(["youtu.be", "www.youtu.be"]);

/**
 * Paths oEmbed actually serves. Matching the bare host instead would claim
 * channel and profile URLs too, and oEmbed 404s on those — which would cost
 * them the perfectly good `og:` tags the fallback resolver would have found.
 */
const VIDEO_PATH = /^\/(?:watch$|shorts\/|live\/|playlist$|embed\/)/;

interface OEmbedResponse {
  title?: string;
  author_name?: string;
  thumbnail_url?: string;
  provider_name?: string;
}

/**
 * YouTube publishes og: tags, so the generic resolver would cope — but its
 * keyless oEmbed endpoint returns the same three fields as small JSON rather
 * than half a megabyte of app shell, and does not change shape the way the
 * page markup does. Cheaper and steadier, for one extra file.
 */
export const youtubeResolver: Resolver = {
  name: "youtube",

  matches(url: URL): boolean {
    if (SHORT_HOSTS.has(url.hostname)) return url.pathname.length > 1;
    return HOSTS.has(url.hostname) && VIDEO_PATH.test(url.pathname);
  },

  async resolve(url: URL): Promise<PreviewData | null> {
    const endpoint = new URL("https://www.youtube.com/oembed");
    endpoint.searchParams.set("url", url.toString());
    endpoint.searchParams.set("format", "json");

    const res = await safeFetch(endpoint.toString(), {
      maxBytes: MAX_HTML_BYTES,
      timeoutMs: TIMEOUT_MS,
      deadlineMs: DEADLINE_MS,
      userAgent: USER_AGENT,
      accept: "application/json",
    });

    return parseOEmbed(res.body.toString("utf8"));
  },
};

/** Split out from the fetch so tests can run it over a captured payload. */
export function parseOEmbed(json: string): PreviewData | null {
  let payload: OEmbedResponse;
  try {
    payload = JSON.parse(json) as OEmbedResponse;
  } catch {
    return null;
  }

  if (!payload.title && !payload.thumbnail_url) return null;

  return {
    siteName: payload.provider_name ?? "YouTube",
    title: payload.title ? collapse(payload.title) : undefined,
    // The channel is the most useful second line oEmbed gives us; there is no
    // description field in the response at all.
    description: payload.author_name
      ? collapse(payload.author_name)
      : undefined,
    // Checked like every other resolver's image. safeFetch would refuse a
    // non-http(s) URL anyway, but a resolver should not hand one back — this
    // was the only one of the three without the guard.
    imageUrl: httpUrl(payload.thumbnail_url),
  };
}

function httpUrl(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:"
      ? url.toString()
      : undefined;
  } catch {
    return undefined;
  }
}
