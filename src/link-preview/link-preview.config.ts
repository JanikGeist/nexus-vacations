/** Everything the unfurler can be tuned or turned off with. */
export const LINK_PREVIEW_ENABLED =
  (process.env["LINK_PREVIEW_ENABLED"] ?? "true") !== "false";

export const TIMEOUT_MS = Number.parseInt(
  process.env["LINK_PREVIEW_TIMEOUT_MS"] ?? "5000",
  10,
);

export const MAX_HTML_BYTES = Number.parseInt(
  process.env["LINK_PREVIEW_MAX_HTML_BYTES"] ?? "524288",
  10,
);

export const MAX_IMAGE_BYTES = Number.parseInt(
  process.env["LINK_PREVIEW_MAX_IMAGE_BYTES"] ?? "5242880",
  10,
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
