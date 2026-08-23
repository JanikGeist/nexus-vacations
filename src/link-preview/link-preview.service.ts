import { Injectable, Logger } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import {
  LINK_PREVIEW_ENABLED,
  MAX_DESCRIPTION,
  MAX_IMAGE_BYTES,
  MAX_SITE_NAME,
  MAX_TITLE,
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

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Unfurls a link in the background and writes the result onto its row.
   *
   * Called without an `await` from `addComment`, the same way notifications
   * are fired: posting a comment must not wait on — or fail because of — a
   * third-party site that is slow, hostile or simply down. Every outcome ends
   * as a status on the row, so nothing here rethrows.
   */
  resolveInBackground(linkId: string, url: string): void {
    if (!LINK_PREVIEW_ENABLED) {
      void this.markFailed(linkId, "link previews are disabled");
      return;
    }
    void this.resolveNow(linkId, url).catch((err: unknown) => {
      this.logger.error(`Unfurl of ${url} crashed: ${String(err)}`);
    });
  }

  /** The awaited form, so tests do not have to race a floating promise. */
  async resolveNow(linkId: string, url: string): Promise<void> {
    const preview = await this.unfurl(url);
    if (!preview) {
      await this.markFailed(linkId, "nothing to preview");
      return;
    }

    await this.prisma.commentLink
      .update({
        where: { id: linkId },
        data: {
          status: "READY",
          siteName: clip(preview.siteName, MAX_SITE_NAME),
          title: clip(preview.title, MAX_TITLE),
          description: clip(preview.description, MAX_DESCRIPTION),
          imageUrl: preview.imageUrl ?? null,
          resolvedAt: new Date(),
        },
      })
      // The comment can be deleted while its link is still being fetched.
      .catch((err: unknown) => {
        this.logger.warn(`Could not store preview for ${url}: ${String(err)}`);
      });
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
    const link = await this.prisma.commentLink.findUnique({
      where: { id: linkId },
    });
    if (!link?.imageUrl) return null;

    const first = await this.tryImage(link.imageUrl);
    if (first) return first;

    const refreshed = await this.refreshImageUrl(linkId, link.url);
    if (!refreshed || refreshed === link.imageUrl) return null;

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

    await this.prisma.commentLink
      .update({
        where: { id: linkId },
        data: { imageUrl: preview.imageUrl, resolvedAt: new Date() },
      })
      .catch(() => undefined);

    return preview.imageUrl;
  }

  private async tryImage(imageUrl: string): Promise<PreviewImage | null> {
    try {
      const res = await safeFetch(imageUrl, {
        maxBytes: MAX_IMAGE_BYTES,
        timeoutMs: TIMEOUT_MS,
        userAgent: USER_AGENT,
        accept: IMAGE_ACCEPT,
      });

      // An expired CDN link often answers with an HTML error page rather than
      // a status, so the media type is the check that actually catches it.
      if (!res.contentType.toLowerCase().startsWith("image/")) return null;

      return { body: res.body, contentType: res.contentType };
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

/** Trims to a column width, keeping whole characters. */
function clip(text: string | undefined, max: number): string | null {
  if (!text) return null;
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;
}
