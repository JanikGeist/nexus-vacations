import {
  BlockedUrlError,
  UpstreamError,
  safeFetch as sharedSafeFetch,
} from "@nexusofconstructs/http/safe-fetch";

/**
 * Fetching a URL a user typed, from inside the Docker network, is the one
 * genuinely dangerous thing this feature does: nexus-user, Keycloak, MySQL,
 * MinIO and every other service are all reachable by name from here. The
 * protection lives in `@nexusofconstructs/http/safe-fetch` (every redirect hop
 * re-checked, the checked IP address pinned for the connection so DNS
 * rebinding can't swap it, size and time capped); this adapter keeps the
 * link-preview call sites short. Nothing in the link-preview code is allowed
 * to call `fetch` directly.
 */
export { BlockedUrlError, UpstreamError };

export interface SafeFetchOptions {
  /** Hard ceiling on the body, enforced while reading — not from a header. */
  maxBytes: number;
  /** Budget for one hop. */
  timeoutMs: number;
  /** Budget for the whole call, redirects included. */
  deadlineMs: number;
  userAgent: string;
  /** Value for the Accept header. */
  accept?: string;
  /**
   * What to do with a body that runs past `maxBytes`. HTML wants "truncate":
   * only the `<head>` is ever read, and a modern page's app shell routinely
   * runs to megabytes. Images want the default "error" — half an image is not
   * an image.
   */
  onOversize?: "error" | "truncate";
}

export interface SafeResponse {
  /** The URL the bytes actually came from, after any redirects. */
  url: string;
  contentType: string;
  body: Buffer;
}

/** GETs a URL a member pasted; anything but a 2xx is an {@link UpstreamError}. */
export async function safeFetch(
  rawUrl: string,
  options: SafeFetchOptions,
): Promise<SafeResponse> {
  const res = await sharedSafeFetch(rawUrl, {
    maxBytes: options.maxBytes,
    timeoutMs: options.timeoutMs,
    deadlineMs: options.deadlineMs,
    onOversize: options.onOversize,
    headers: {
      "user-agent": options.userAgent,
      accept: options.accept ?? "*/*",
      "accept-language": "en;q=0.9",
    },
  });
  if (!res.ok) {
    throw new UpstreamError(`responded ${res.status}`, res.status);
  }
  return { url: res.url, contentType: res.contentType, body: res.body };
}
