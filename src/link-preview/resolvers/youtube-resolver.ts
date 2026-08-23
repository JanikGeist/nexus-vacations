import { safeFetch } from "../safe-fetch";
import { MAX_HTML_BYTES, TIMEOUT_MS, USER_AGENT } from "../link-preview.config";
import { collapse } from "./html-meta";
import type { PreviewData, Resolver } from "./resolver";

const HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtu.be",
  "www.youtu.be",
]);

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
    return HOSTS.has(url.hostname);
  },

  async resolve(url: URL): Promise<PreviewData | null> {
    const endpoint = new URL("https://www.youtube.com/oembed");
    endpoint.searchParams.set("url", url.toString());
    endpoint.searchParams.set("format", "json");

    const res = await safeFetch(endpoint.toString(), {
      maxBytes: MAX_HTML_BYTES,
      timeoutMs: TIMEOUT_MS,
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
    imageUrl: payload.thumbnail_url,
  };
}
