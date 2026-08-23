import { MAX_URL } from "./link-preview.config";

const URL_PATTERN = /https?:\/\/[^\s<>"']+/gi;

export { trimTrailingPunctuation };

/**
 * The first http(s) URL in a comment body, normalised, or null.
 *
 * Only the first: one card per comment is what a messenger does, and a comment
 * pasting five links would otherwise bury the thread under five cards.
 */
export function extractFirstUrl(body: string): string | null {
  for (const match of body.matchAll(URL_PATTERN)) {
    const candidate = trimTrailingPunctuation(match[0]);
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

/** Closers that might end the URL, paired with the opener that keeps them. */
const BRACKETS: Record<string, string> = {
  ")": "(",
  "）": "（",
  "]": "[",
  "}": "{",
  ">": "<",
};

const SENTENCE_PUNCTUATION = new Set([".", ",", ";", ":", "!", "?", "'", '"']);

/**
 * Strips punctuation that ended the sentence rather than the URL.
 *
 * A trailing bracket is only dropped when nothing in the URL opened it —
 * "see https://x.com/a)" loses the bracket, but
 * "https://en.wikipedia.org/wiki/Lisbon_(disambiguation)" keeps it. Without
 * the pairing check a Wikipedia disambiguation link, or a Maps URL with a
 * parenthesised segment, silently unfurls and links to a 404.
 */
function trimTrailingPunctuation(url: string): string {
  let end = url.length;

  while (end > 0) {
    const char = url[end - 1] as string;

    if (SENTENCE_PUNCTUATION.has(char)) {
      end--;
      continue;
    }

    const opener = BRACKETS[char];
    if (opener !== undefined) {
      const slice = url.slice(0, end);
      const opened = slice.split(opener).length - 1;
      const closed = slice.split(char).length - 1;
      // More closers than openers means this one is not ours.
      if (closed > opened) {
        end--;
        continue;
      }
    }

    break;
  }

  return url.slice(0, end);
}
