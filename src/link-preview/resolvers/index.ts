import { instagramResolver } from "./instagram-resolver";
import { ogResolver } from "./og-resolver";
import type { PreviewData, Resolver } from "./resolver";
import { youtubeResolver } from "./youtube-resolver";

/**
 * Site-specific resolvers first, the Open Graph fallback last — it matches
 * everything, so anything after it would be unreachable.
 */
export const RESOLVERS: readonly Resolver[] = [
  instagramResolver,
  youtubeResolver,
  ogResolver,
];

export function resolverFor(url: URL): Resolver {
  // The fallback matches everything, so find() cannot come back empty; the
  // `?? ogResolver` is only there to say so to the type checker.
  return RESOLVERS.find((resolver) => resolver.matches(url)) ?? ogResolver;
}

export type { PreviewData, Resolver };
