/**
 * Just enough HTML parsing to read a handful of meta tags.
 *
 * A real DOM parser would be a new dependency for the sake of four attributes,
 * on documents this service already refuses to trust or execute. The regexes
 * below are deliberately narrow: they read attributes off `<meta>` and the
 * text of `<title>`, and anything they cannot make sense of simply goes
 * missing from the card.
 */

/**
 * Every quantifier here is bounded, and that is the whole point.
 *
 * The unbounded originals were quadratic on hostile input: `[a-zA-Z-]+` before
 * a `=` backtracks one character at a time from every start offset, so a
 * single `<meta ` followed by half a megabyte of letters pinned the event loop
 * for minutes — a denial of service on the whole service, reachable by pasting
 * one link into a comment. The bounds cap the backtracking per position, which
 * makes the scan linear in the document.
 *
 * The limits are far above anything a real page uses: attribute names are a
 * dozen characters, and an `og:description` worth reading is a few hundred.
 */
const META_TAG = /<meta\b[^>]{0,4096}>/gi;
const ATTR =
  /([a-zA-Z-]{1,64})\s{0,16}=\s{0,16}("([^"]{0,4096})"|'([^']{0,4096})'|([^\s"'>]{1,4096}))/g;
const TITLE_TAG = /<title[^>]{0,256}>([\s\S]{0,1024}?)<\/title>/i;

/**
 * How much of the document to scan. Open Graph tags live in `<head>`, so the
 * body is only ever cost — and on a hostile page, cost is the attack.
 */
const MAX_SCAN_BYTES = 131072;
const HEAD_END = /<\/head\s{0,16}>/i;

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

  for (const tag of headOf(html).matchAll(META_TAG)) {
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
  const match = TITLE_TAG.exec(headOf(html));
  if (!match?.[1]) return undefined;
  const text = collapse(decodeEntities(match[1]));
  return text || undefined;
}

/**
 * The part of the document worth scanning: everything up to `</head>`, and in
 * any case no more than `MAX_SCAN_BYTES`. A page that never closes its head —
 * or never opens one — is truncated rather than trusted.
 */
function headOf(html: string): string {
  const capped =
    html.length > MAX_SCAN_BYTES ? html.slice(0, MAX_SCAN_BYTES) : html;
  const end = HEAD_END.exec(capped);
  return end ? capped.slice(0, end.index) : capped;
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
