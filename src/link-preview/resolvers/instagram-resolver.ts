import { safeFetch } from "../safe-fetch";
import {
  DEADLINE_MS,
  MAX_HTML_BYTES,
  TIMEOUT_MS,
  USER_AGENT,
} from "../link-preview.config";
import { collapse, decodeEntities } from "./html-meta";
import type { PreviewData, Resolver } from "./resolver";

/** `/p/`, `/reel/` and the legacy `/tv/` all identify a post by shortcode. */
const POST_PATH = /^\/(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)/;

const HOSTS = new Set([
  "instagram.com",
  "www.instagram.com",
  "m.instagram.com",
  "instagr.am",
  "www.instagr.am",
]);

/** `<img class="EmbeddedMediaImage" ... src="https://scontent...">` */
const EMBEDDED_IMAGE =
  /<img[^>]+class="[^"]*EmbeddedMediaImage[^"]*"[^>]+src="([^"]+)"/i;
/** Same tag with the attributes the other way round, which also occurs. */
const EMBEDDED_IMAGE_ALT =
  /<img[^>]+src="([^"]+)"[^>]+class="[^"]*EmbeddedMediaImage[^"]*"/i;
/** The JSON blob the embed page also ships some of its data in. */
const DISPLAY_URL = /"display_url"\s*:\s*"([^"]+)"/;

/**
 * The account, taken from the deep link the embed puts on every profile
 * mention. More stable than the class names around it, which change often.
 */
const USERNAME_LINK = /data-ios-link="user\?username=([^&"]+)/;
/** JSON fallback, for an embed variant that ships the account that way. */
const USERNAME_JSON = /"username"\s*:\s*"([^"]+)"/;

/**
 * The caption block. The `/captioned/` variant renders it as markup — the
 * poster's own username as a link, then the caption text with `<br />`s and
 * hashtag anchors in it — and closes with the comments block.
 */
const CAPTION_BLOCK =
  /<div class="Caption">([\s\S]*?)<div class="CaptionComments"/;
/** The poster's name, repeated at the head of the caption block. */
const CAPTION_USERNAME = /^\s*<a[^>]*class="CaptionUsername"[\s\S]*?<\/a>/;
/** JSON fallback for the caption. */
const CAPTION_JSON = /"caption"\s*:\s*"((?:[^"\\]|\\.)*)"/;

const MAX_CAPTION = 300;

/**
 * Instagram, which is the case the whole feature was asked for.
 *
 * A plain GET of a post URL returns a login wall with no useful og: tags, so
 * the generic resolver gets nothing from it. The public embed endpoint —
 * what an `<iframe>` on someone else's blog loads — still serves the image and
 * caption without a session, so that is what this fetches.
 *
 * This is undocumented and Meta discourages it, so treat it as expected to
 * break one day. When it does, the failure is contained: `resolve` returns
 * null, the link is marked FAILED, and the thread shows a plain clickable URL
 * exactly as it did before this feature existed.
 */
export const instagramResolver: Resolver = {
  name: "instagram",

  matches(url: URL): boolean {
    return HOSTS.has(url.hostname) && POST_PATH.test(url.pathname);
  },

  async resolve(url: URL): Promise<PreviewData | null> {
    const shortcode = POST_PATH.exec(url.pathname)?.[1];
    if (!shortcode) return null;

    const res = await safeFetch(
      `https://www.instagram.com/p/${shortcode}/embed/captioned/`,
      {
        maxBytes: MAX_HTML_BYTES,
        timeoutMs: TIMEOUT_MS,
        deadlineMs: DEADLINE_MS,
        userAgent: USER_AGENT,
        accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
        onOversize: "truncate",
      },
    );

    return parseInstagramEmbed(res.body.toString("utf8"));
  },
};

/** Split out from the fetch so tests can run it over a captured embed page. */
export function parseInstagramEmbed(html: string): PreviewData | null {
  const image =
    EMBEDDED_IMAGE.exec(html)?.[1] ??
    EMBEDDED_IMAGE_ALT.exec(html)?.[1] ??
    unescapeJson(DISPLAY_URL.exec(html)?.[1]);

  const imageUrl = image ? decodeEntities(image) : undefined;
  if (!imageUrl || !/^https?:\/\//i.test(imageUrl)) return null;

  const username =
    USERNAME_LINK.exec(html)?.[1] ?? USERNAME_JSON.exec(html)?.[1];
  const caption =
    parseCaptionBlock(html) ?? unescapeJson(CAPTION_JSON.exec(html)?.[1]);

  return {
    siteName: "Instagram",
    title: username ? `@${decodeEntities(username)}` : "Instagram",
    description: caption ? clip(collapse(caption), MAX_CAPTION) : undefined,
    imageUrl,
  };
}

/**
 * Pulls the caption text out of the markup block, dropping the username link
 * that heads it — the account already carries the title, and repeating it as
 * the first word of the description reads like a bug.
 */
function parseCaptionBlock(html: string): string | undefined {
  const block = CAPTION_BLOCK.exec(html)?.[1];
  if (!block) return undefined;

  const text = collapse(
    decodeEntities(
      block
        .replace(CAPTION_USERNAME, "")
        // Line breaks are the caption's own paragraphing; without this the
        // last word of one line runs into the first of the next.
        .replace(/<br\s*\/?>/gi, " ")
        // An unterminated tag runs to the end, so no "<" of the markup is left.
        .replace(/<[^>]*(?:>|$)/g, ""),
    ),
  );

  return text || undefined;
}

/**
 * The embed page carries its strings inside JSON, so they arrive with JSON's
 * escapes — `ä`, `\/`, `\n` — still in them.
 */
function unescapeJson(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    return JSON.parse(`"${value}"`) as string;
  } catch {
    return undefined;
  }
}

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;
}
