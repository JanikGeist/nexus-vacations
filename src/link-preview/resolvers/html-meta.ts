/**
 * Just enough HTML parsing to read a handful of meta tags.
 *
 * A real DOM parser would be a new dependency for the sake of four attributes,
 * on documents this service already refuses to trust or execute. The regexes
 * below are deliberately narrow: they read attributes off `<meta>` and the
 * text of `<title>`, and anything they cannot make sense of simply goes
 * missing from the card.
 */

const META_TAG = /<meta\b[^>]*>/gi;
const ATTR = /([a-zA-Z-]+)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+))/g;
const TITLE_TAG = /<title[^>]*>([\s\S]*?)<\/title>/i;

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  "#39": "'",
};

/**
 * Every `<meta>` in the document, keyed by its `property` or `name`, lowercased.
 *
 * First occurrence wins — a page that repeats `og:image` for several sizes
 * lists the one it considers primary first.
 */
export function parseMetaTags(html: string): Map<string, string> {
  const tags = new Map<string, string>();

  for (const tag of html.matchAll(META_TAG)) {
    const attrs = parseAttributes(tag[0]);
    const key = (attrs.get("property") ?? attrs.get("name"))?.toLowerCase();
    const value = attrs.get("content");
    if (!key || !value) continue;
    if (!tags.has(key)) tags.set(key, decodeEntities(value));
  }

  return tags;
}

/** The document's `<title>`, decoded and collapsed, or undefined. */
export function parseTitle(html: string): string | undefined {
  const match = TITLE_TAG.exec(html);
  if (!match?.[1]) return undefined;
  const text = collapse(decodeEntities(match[1]));
  return text || undefined;
}

function parseAttributes(tag: string): Map<string, string> {
  const attrs = new Map<string, string>();
  for (const attr of tag.matchAll(ATTR)) {
    const name = attr[1]?.toLowerCase();
    if (!name) continue;
    const value = attr[3] ?? attr[4] ?? attr[5] ?? "";
    if (!attrs.has(name)) attrs.set(name, value);
  }
  return attrs;
}

/**
 * Decodes the entities that actually turn up in meta content. Titles are full
 * of `&amp;` and `&#039;`, and a card showing those raw looks broken.
 */
export function decodeEntities(text: string): string {
  return text.replace(
    /&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g,
    (match, entity: string) => {
      const lower = entity.toLowerCase();
      if (lower.startsWith("#x")) {
        const code = Number.parseInt(entity.slice(2), 16);
        return Number.isFinite(code) ? safeFromCodePoint(code, match) : match;
      }
      if (lower.startsWith("#")) {
        const code = Number.parseInt(entity.slice(1), 10);
        return Number.isFinite(code) ? safeFromCodePoint(code, match) : match;
      }
      return NAMED_ENTITIES[lower] ?? match;
    },
  );
}

function safeFromCodePoint(code: number, fallback: string): string {
  if (code < 0 || code > 0x10ffff) return fallback;
  try {
    return String.fromCodePoint(code);
  } catch {
    return fallback;
  }
}

/** Whitespace in HTML is free-form; a card's single line of text is not. */
export function collapse(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}
