import { safeFetch } from "../safe-fetch";
import {
  DEADLINE_MS,
  MAX_HTML_BYTES,
  TIMEOUT_MS,
  USER_AGENT,
} from "../link-preview.config";
import { collapse, parseMetaTags, parseTitle } from "./html-meta";
import type { PreviewData, Resolver } from "./resolver";

const ACCEPT = "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8";

/**
 * The fallback, and the one that does most of the work: anything publishing
 * Open Graph tags — Airbnb, Booking.com, TripAdvisor, news sites, blogs —
 * unfurls through here with no site-specific code at all.
 *
 * Twitter card tags are read as a second choice because a fair number of sites
 * fill those in more carefully than their og: equivalents, and `<title>` as a
 * third, which is often all a small blog offers.
 */
export const ogResolver: Resolver = {
  name: "opengraph",

  // The fallback matches everything; the registry only reaches it last.
  matches: () => true,

  async resolve(url: URL): Promise<PreviewData | null> {
    const res = await safeFetch(url.toString(), {
      maxBytes: MAX_HTML_BYTES,
      timeoutMs: TIMEOUT_MS,
      deadlineMs: DEADLINE_MS,
      userAgent: USER_AGENT,
      accept: ACCEPT,
      onOversize: "truncate",
    });

    if (!res.contentType.toLowerCase().includes("html")) return null;

    return parseOpenGraph(decodeBody(res.body, res.contentType), res.url);
  },
};

/**
 * Exported separately from the fetch so the tests can run it over a captured
 * page without a network at all.
 *
 * `baseUrl` is the URL the bytes came from rather than the one that was
 * pasted: a relative `og:image` on a page reached through a redirect has to
 * resolve against where it ended up.
 */
export function parseOpenGraph(
  html: string,
  baseUrl: string,
): PreviewData | null {
  const meta = parseMetaTags(html);

  const title =
    meta.get("og:title") ?? meta.get("twitter:title") ?? parseTitle(html);
  const description =
    meta.get("og:description") ?? meta.get("twitter:description");
  const image =
    meta.get("og:image:secure_url") ??
    meta.get("og:image:url") ??
    meta.get("og:image") ??
    meta.get("twitter:image") ??
    meta.get("twitter:image:src");

  const preview: PreviewData = {
    siteName: optional(meta.get("og:site_name") ?? hostOf(baseUrl)),
    title: optional(title),
    description: optional(description),
    imageUrl: absolutise(image, baseUrl),
  };

  // A card with nothing but a hostname on it is worse than no card, so this
  // counts as a failed unfurl rather than an empty success.
  if (!preview.title && !preview.imageUrl) return null;

  return preview;
}

/**
 * Decodes the page with the encoding it says it uses.
 *
 * Assuming UTF-8 turns "Café Santé" into "Caf\uFFFD Sant\uFFFD" on the older
 * Latin-1 sites that European hotels and restaurants still run — exactly the
 * kind of link a trip thread collects. Only the encodings Node decodes natively
 * are honoured; anything more exotic falls back to UTF-8, which is no worse
 * than not looking.
 */
function decodeBody(body: Buffer, contentType: string): string {
  const charset = (
    /charset\s*=\s*"?([\w-]+)/i.exec(contentType)?.[1] ??
    // A page whose header omits the charset usually declares it in the markup;
    // the declaration is ASCII either way, so reading it as UTF-8 is safe.
    /<meta[^>]+charset\s*=\s*"?([\w-]+)/i.exec(
      body.subarray(0, 2048).toString("utf8"),
    )?.[1] ??
    "utf-8"
  ).toLowerCase();

  // windows-1252 is a superset of latin1 that differs only in the C1 range;
  // treating them alike recovers the accented characters, which is the point.
  if (
    charset === "iso-8859-1" ||
    charset === "latin1" ||
    charset === "windows-1252"
  ) {
    return body.toString("latin1");
  }

  return body.toString("utf8");
}

function optional(text: string | undefined): string | undefined {
  if (!text) return undefined;
  const collapsed = collapse(text);
  return collapsed || undefined;
}

function hostOf(baseUrl: string): string | undefined {
  try {
    return new URL(baseUrl).hostname.replace(/^www\./, "");
  } catch {
    return undefined;
  }
}

/**
 * Resolves a possibly-relative image reference. Protocol-relative `//host/x`
 * is common enough in the wild that `new URL` handling it for free is the
 * reason this does not try to be cleverer.
 */
function absolutise(
  image: string | undefined,
  baseUrl: string,
): string | undefined {
  if (!image) return undefined;
  try {
    const resolved = new URL(image.trim(), baseUrl);
    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") {
      return undefined;
    }
    return resolved.toString();
  } catch {
    return undefined;
  }
}
