import { Injectable, Logger } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import {
  DEADLINE_MS,
  IMAGE_CACHE_MAX_BYTES,
  IMAGE_CACHE_TTL_MS,
  LINK_PREVIEW_ENABLED,
  MAX_DESCRIPTION,
  MAX_IMAGE_BYTES,
  MAX_SITE_NAME,
  MAX_TITLE,
  MAX_URL,
  TIMEOUT_MS,
  USER_AGENT,
} from "./link-preview.config";
import { resolverFor } from "./resolvers";
import type { PreviewData } from "./resolvers";
import { BlockedUrlError, UpstreamError, safeFetch } from "./safe-fetch";

/** Bytes of a preview image, ready to be handed back to a trip member. */
export interface PreviewImage {
  body: Buffer;
  contentType: string;
}

const IMAGE_ACCEPT = "image/avif,image/webp,image/apng,image/*;q=0.8";

@Injectable()
export class LinkPreviewService {
  private readonly logger = new Logger(LinkPreviewService.name);

  /**
   * Fetched images, held briefly in memory.
   *
   * The proxy route is hit by an `<img>` tag, so without this every member
   * scrolling a thread re-fetches every card from its origin — and a card
   * whose image has died pays for two outbound requests each time, since the
   * miss triggers a re-resolve. `Cache-Control` only ever covers one browser
   * re-reading its own copy. Sized in bytes rather than entries because the
   * entries are images.
   */
  private readonly images = new ImageCache(
    IMAGE_CACHE_MAX_BYTES,
    IMAGE_CACHE_TTL_MS,
  );

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Unfurls a link in the background and writes the result onto its row.
   *
   * Called without an `await` from `addComment`, the same way notifications
   * are fired: posting a comment must not wait on — or fail because of — a
   * third-party site that is slow, hostile or simply down. Every outcome ends
   * as a status on the row, so nothing here rethrows.
   */
  resolveInBackground(
    linkId: string,
    url: string,
    /**
     * Run once the row has reached READY or FAILED, however it got there — the
     * hook the live channel uses to tell open threads to re-read the card.
     * Never given a reason to distinguish the two: the client re-fetches the
     * comment either way.
     */
    onSettled?: () => void,
  ): void {
    const settle = (): void => {
      if (!onSettled) return;
      try {
        onSettled();
      } catch (err: unknown) {
        this.logger.warn(`Unfurl settle hook for ${url} threw: ${String(err)}`);
      }
    };

    if (!LINK_PREVIEW_ENABLED) {
      void this.markFailed(linkId, "link previews are disabled").finally(
        settle,
      );
      return;
    }
    void this.resolveNow(linkId, url)
      .catch((err: unknown) => {
        this.logger.error(`Unfurl of ${url} crashed: ${String(err)}`);
      })
      .finally(settle);
  }

  /** The awaited form, so tests do not have to race a floating promise. */
  async resolveNow(linkId: string, url: string): Promise<void> {
    const preview = await this.unfurl(url);
    if (!preview) {
      await this.markFailed(linkId, "nothing to preview");
      return;
    }

    try {
      await this.prisma.commentLink.update({
        where: { id: linkId },
        data: {
          status: "READY",
          siteName: clip(preview.siteName, MAX_SITE_NAME),
          title: clip(preview.title, MAX_TITLE),
          description: clip(preview.description, MAX_DESCRIPTION),
          // Not clipped: a truncated URL is a guaranteed 404, so an image
          // reference too long for the column is no image at all. The card
          // keeps its text.
          imageUrl: fitsColumn(preview.imageUrl, MAX_URL),
          resolvedAt: new Date(),
        },
      });
    } catch (err: unknown) {
      // A deleted comment takes its links with it, and losing that race is
      // normal. Anything else means the row is still there and would sit at
      // PENDING for good — the thread has to be told to stop waiting.
      if (isMissingRow(err)) {
        this.logger.warn(`Link ${linkId} vanished while unfurling ${url}`);
        return;
      }
      this.logger.error(`Could not store preview for ${url}: ${String(err)}`);
      await this.markFailed(linkId, "could not store the preview");
    }
  }

  /**
   * Fetches a link's preview image on behalf of a trip member.
   *
   * Nothing is cached here on purpose — only the image's URL is stored, and
   * the browser's own cache (see the route's Cache-Control) absorbs repeat
   * views. What this does handle is the cost of that choice: the signed CDN
   * URLs Instagram hands out expire, so a stale one is re-resolved from the
   * original post and retried exactly once before giving up.
   */
  async fetchImage(linkId: string): Promise<PreviewImage | null> {
    // The flag has to hold here too, not just on the unfurl. Otherwise turning
    // the feature off still leaves every already-stored card making outbound
    // requests on behalf of whoever opens the thread — which is exactly the
    // thing an operator flips this switch to stop.
    if (!LINK_PREVIEW_ENABLED) return null;

    const cached = this.images.get(linkId);
    if (cached) return cached;

    const link = await this.prisma.commentLink.findUnique({
      where: { id: linkId },
    });
    if (!link?.imageUrl) return null;

    const image = await this.resolveImage(linkId, link.url, link.imageUrl);
    if (image) this.images.set(linkId, image);
    return image;
  }

  private async resolveImage(
    linkId: string,
    linkUrl: string,
    imageUrl: string,
  ): Promise<PreviewImage | null> {
    const first = await this.tryImage(imageUrl);
    if (first) return first;

    const refreshed = await this.refreshImageUrl(linkId, linkUrl);
    if (!refreshed || refreshed === imageUrl) return null;

    return this.tryImage(refreshed);
  }

  /**
   * Re-runs the resolver for a link whose image URL no longer works, and
   * returns the fresh URL. Null when the source itself is gone.
   */
  private async refreshImageUrl(
    linkId: string,
    url: string,
  ): Promise<string | null> {
    const preview = await this.unfurl(url);
    if (!preview?.imageUrl) return null;

    const imageUrl = fitsColumn(preview.imageUrl, MAX_URL);
    if (!imageUrl) return null;

    await this.prisma.commentLink
      .update({
        where: { id: linkId },
        data: { imageUrl, resolvedAt: new Date() },
      })
      // Only the stored copy is lost if this fails; the caller still gets the
      // fresh URL and the image still loads this time round.
      .catch((err: unknown) => {
        this.logger.warn(
          `Could not store refreshed image URL for link ${linkId}: ${String(err)}`,
        );
      });

    return imageUrl;
  }

  private async tryImage(imageUrl: string): Promise<PreviewImage | null> {
    try {
      const res = await safeFetch(imageUrl, {
        maxBytes: MAX_IMAGE_BYTES,
        timeoutMs: TIMEOUT_MS,
        deadlineMs: DEADLINE_MS,
        userAgent: USER_AGENT,
        accept: IMAGE_ACCEPT,
      });

      // An allowlist, not an `image/` prefix test. The type is echoed back on
      // this service's own origin, and `image/svg+xml` passes any such prefix
      // test while being a scriptable document — opening that image URL
      // directly would run the origin's script under our domain, with the SSO
      // cookie. The listed types are the only ones a preview image is ever in.
      const type = normaliseImageType(res.contentType);
      if (!type) {
        this.logger.warn(
          `Refused preview image ${imageUrl}: ${res.contentType}`,
        );
        return null;
      }

      // The normalised constant is returned, never the origin's own header, so
      // nothing an attacker writes reaches a response header.
      return { body: res.body, contentType: type };
    } catch (err: unknown) {
      if (err instanceof BlockedUrlError) {
        this.logger.warn(`Refused preview image ${imageUrl}: ${err.message}`);
        return null;
      }
      if (err instanceof UpstreamError) return null;
      throw err;
    }
  }

  /** Picks a resolver and runs it, turning every failure into null. */
  private async unfurl(url: string): Promise<PreviewData | null> {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return null;
    }

    const resolver = resolverFor(parsed);
    try {
      return await resolver.resolve(parsed);
    } catch (err: unknown) {
      // Expected often enough to be noise at error level: paywalls, bot walls,
      // dead links, and the SSRF guard doing its job.
      this.logger.warn(
        `${resolver.name} could not unfurl ${url}: ${String(err)}`,
      );
      return null;
    }
  }

  private async markFailed(linkId: string, reason: string): Promise<void> {
    await this.prisma.commentLink
      .update({
        where: { id: linkId },
        data: { status: "FAILED", resolvedAt: new Date() },
      })
      .catch((err: unknown) => {
        this.logger.warn(
          `Could not mark link ${linkId} failed (${reason}): ${String(err)}`,
        );
      });
  }
}

/** Media types a preview image may be served as. */
const IMAGE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/avif",
]);

/** The canonical type for a response, or null if it is not a picture. */
function normaliseImageType(contentType: string): string | null {
  const type = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (IMAGE_TYPES.has(type)) return type;
  // A handful of CDNs still say image/jpg.
  if (type === "image/jpg") return "image/jpeg";
  return null;
}

/**
 * Trims to a column width without splitting a character in half.
 *
 * `slice` counts UTF-16 units, so an emoji — which Instagram titles are full
 * of — straddling the boundary leaves a lone surrogate behind. That is not a
 * valid string: MySQL stores it as a replacement character at best, and the
 * query engine can reject the parameter outright, which would wedge the row.
 */
function clip(text: string | undefined, max: number): string | null {
  if (!text) return null;
  const points = [...text];
  if (points.length <= max) return text;
  return `${points
    .slice(0, max - 1)
    .join("")
    .trimEnd()}…`;
}

/** A value short enough for its column, or null — never a truncated URL. */
function fitsColumn(value: string | undefined, max: number): string | null {
  if (!value) return null;
  return value.length <= max ? value : null;
}

/** Prisma's "record to update not found". */
function isMissingRow(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    (err as { code?: unknown }).code === "P2025"
  );
}

/**
 * A byte-bounded, TTL'd store of preview images, in the spirit of the
 * hand-rolled cache in `geocoding.client.ts` — this service takes no cache
 * dependency. Insertion-ordered eviction: the oldest entries go first, which
 * for images fetched on demand is close enough to least-recently-used without
 * the bookkeeping.
 */
class ImageCache {
  private readonly entries = new Map<
    string,
    { image: PreviewImage; at: number }
  >();
  private bytes = 0;

  constructor(
    private readonly maxBytes: number,
    private readonly ttlMs: number,
  ) {}

  get(key: string): PreviewImage | null {
    const entry = this.entries.get(key);
    if (!entry) return null;
    if (Date.now() - entry.at > this.ttlMs) {
      this.delete(key);
      return null;
    }
    return entry.image;
  }

  set(key: string, image: PreviewImage): void {
    // An image larger than the whole budget would evict everything else to
    // store itself, so it is simply not cached.
    if (image.body.byteLength > this.maxBytes) return;

    this.delete(key);
    this.entries.set(key, { image, at: Date.now() });
    this.bytes += image.body.byteLength;

    for (const oldest of this.entries.keys()) {
      if (this.bytes <= this.maxBytes) break;
      this.delete(oldest);
    }
  }

  private delete(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.bytes -= entry.image.body.byteLength;
    this.entries.delete(key);
  }
}
