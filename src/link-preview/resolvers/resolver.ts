/** What an unfurl produces, before it is clipped and stored. */
export interface PreviewData {
  siteName?: string;
  title?: string;
  description?: string;
  /** Absolute URL on the origin's own CDN. */
  imageUrl?: string;
}

/**
 * A site-specific way of turning a URL into preview data.
 *
 * Most of the web needs none of these — `og-resolver` handles anything that
 * publishes Open Graph tags. A resolver earns its place only when a site
 * actively will not serve those tags to an anonymous client, which today means
 * Instagram, or when it offers something more stable than scraping, which is
 * YouTube's oEmbed endpoint.
 */
export interface Resolver {
  readonly name: string;
  matches(url: URL): boolean;
  resolve(url: URL): Promise<PreviewData | null>;
}
