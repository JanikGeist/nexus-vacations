import { MAX_URL } from "./link-preview.config";

/**
 * Characters that commonly sit right after a URL in prose but are almost never
 * meant as part of it — "look at https://x.com/y." should not unfurl a path
 * ending in a full stop.
 */
const TRAILING_JUNK = /[.,;:!?'"）)\]}>]+$/;

const URL_PATTERN = /https?:\/\/[^\s<>"']+/gi;

/**
 * The first http(s) URL in a comment body, normalised, or null.
 *
 * Only the first: one card per comment is what a messenger does, and a comment
 * pasting five links would otherwise bury the thread under five cards.
 */
export function extractFirstUrl(body: string): string | null {
  for (const match of body.matchAll(URL_PATTERN)) {
    const candidate = match[0].replace(TRAILING_JUNK, "");
    const normalised = normaliseUrl(candidate);
    if (normalised) return normalised;
  }
  return null;
}

/**
 * Lowercases the parts that are case-insensitive and drops the fragment, which
 * never reaches the server and so can never change what the preview shows.
 * Returns null for anything that is not a usable absolute http(s) URL.
 */
export function normaliseUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (!url.hostname) return null;

  url.hash = "";
  url.protocol = url.protocol.toLowerCase();
  url.hostname = url.hostname.toLowerCase();

  const normalised = url.toString();
  return normalised.length <= MAX_URL ? normalised : null;
}
