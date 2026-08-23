/** Everything the unfurler can be tuned or turned off with. */
export const LINK_PREVIEW_ENABLED =
  (process.env["LINK_PREVIEW_ENABLED"] ?? "true") !== "false";

/**
 * Reads a positive-integer setting, refusing to start on a value that does not
 * make sense.
 *
 * A bare `parseInt` is the wrong tool here even though it is what the rest of
 * this service uses: `"5mb"` parses to `5`, and `"bogus"` to `NaN`. Both slip
 * through silently, and for the byte caps the second one is serious — the cap
 * is enforced with `total > maxBytes`, which is always false against NaN, so a
 * typo in an env file would quietly remove the one limit standing between this
 * service and an attacker-controlled response read into memory unbounded.
 * Failing at startup is the only outcome an operator can actually notice.
 */
function positiveInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;

  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(
      `${name} must be a positive integer, got ${JSON.stringify(raw)}`,
    );
  }
  return value;
}

export const TIMEOUT_MS = positiveInt("LINK_PREVIEW_TIMEOUT_MS", 5000);
export const MAX_HTML_BYTES = positiveInt(
  "LINK_PREVIEW_MAX_HTML_BYTES",
  524288,
);
export const MAX_IMAGE_BYTES = positiveInt(
  "LINK_PREVIEW_MAX_IMAGE_BYTES",
  5242880,
);

/**
 * Ceiling on one `safeFetch`, redirects included, and on a whole image request.
 * Without it `TIMEOUT_MS` is a per-hop budget that multiplies: four hops plus
 * the re-resolve-and-retry path would let a single member's `<img>` hold a
 * request handler for a minute.
 */
export const DEADLINE_MS = positiveInt(
  "LINK_PREVIEW_DEADLINE_MS",
  TIMEOUT_MS * 3,
);

/**
 * How long a fetched preview image is held in memory, and how much memory all
 * of them together may occupy. Without this the proxy route re-fetches from
 * the origin for every member on every scroll — `Cache-Control` covers one
 * browser re-reading its own copy, not a thread with five people in it.
 */
export const IMAGE_CACHE_TTL_MS = positiveInt(
  "LINK_PREVIEW_IMAGE_CACHE_TTL_MS",
  300000,
);
export const IMAGE_CACHE_MAX_BYTES = positiveInt(
  "LINK_PREVIEW_IMAGE_CACHE_MAX_BYTES",
  33554432,
);

/**
 * A plain crawler UA gets a login wall or an empty shell from most of the
 * sites worth previewing, so this claims to be a browser. It still names the
 * service, so an operator seeing it in a log has something to search for.
 */
export const USER_AGENT =
  process.env["LINK_PREVIEW_USER_AGENT"] ??
  "Mozilla/5.0 (compatible; nexus-vacations link preview; +https://nexusofconstructs.de)";

/** Column widths in `CommentLink`; text is clipped rather than rejected. */
export const MAX_TITLE = 300;
export const MAX_DESCRIPTION = 500;
export const MAX_SITE_NAME = 100;
export const MAX_URL = 2048;
