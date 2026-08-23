import { lookup } from "dns/promises";
import { isIP } from "net";

/**
 * Fetching a URL a user typed, from inside the Docker network, is the one
 * genuinely dangerous thing this feature does: nexus-user, Keycloak, MySQL,
 * MinIO and every other service are all reachable by name from here, and none
 * of them expects requests smuggled in through a comment body. Everything in
 * this file exists to make that fetch safe — nothing else in the link-preview
 * code is allowed to call `fetch` directly.
 */

/** Rejected before a single packet left the process. */
export class BlockedUrlError extends Error {
  constructor(reason: string) {
    super(`Blocked URL: ${reason}`);
    this.name = "BlockedUrlError";
  }
}

/** The upstream said something, but not something we can use. */
export class UpstreamError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
  ) {
    super(message);
    this.name = "UpstreamError";
  }
}

export interface SafeFetchOptions {
  /** Hard ceiling on the body, enforced while reading — not from a header. */
  maxBytes: number;
  timeoutMs: number;
  userAgent: string;
  /** Value for the Accept header. */
  accept?: string;
}

export interface SafeResponse {
  /** The URL the bytes actually came from, after any redirects. */
  url: string;
  contentType: string;
  body: Buffer;
}

const MAX_REDIRECTS = 3;

/** Ports a public site is served on. Anything else is someone poking around. */
const ALLOWED_PORTS = new Set([80, 443]);

/**
 * Throws unless the URL is one it is safe to send a request to.
 *
 * Exported for the redirect loop below and for the tests, which are the real
 * documentation of what this rejects.
 */
export async function assertFetchable(url: URL): Promise<void> {
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new BlockedUrlError(`unsupported scheme ${url.protocol}`);
  }
  if (url.username || url.password) {
    throw new BlockedUrlError("credentials in URL");
  }

  const port = url.port ? Number.parseInt(url.port, 10) : defaultPort(url);
  if (!ALLOWED_PORTS.has(port)) {
    throw new BlockedUrlError(`port ${port} is not a public web port`);
  }

  // A bracketed IPv6 literal arrives as "[::1]"; isIP wants it bare.
  const host = url.hostname.replace(/^\[|\]$/g, "");

  if (isIP(host)) {
    assertPublicAddress(host);
    return;
  }

  let addresses: { address: string }[];
  try {
    addresses = await lookup(host, { all: true });
  } catch {
    throw new BlockedUrlError(`${host} does not resolve`);
  }
  if (addresses.length === 0) {
    throw new BlockedUrlError(`${host} does not resolve`);
  }
  // Every address, not just the first: a name that resolves to both a public
  // and a private address must not be reachable through the public half.
  for (const { address } of addresses) assertPublicAddress(address);
}

function defaultPort(url: URL): number {
  return url.protocol === "https:" ? 443 : 80;
}

/**
 * Rejects anything that is not a routable public address.
 *
 * This is a denylist rather than an allowlist because the feature is a general
 * unfurler — the set of sites a member might paste is the whole web. What it
 * does not defend against is DNS rebinding, where the name resolves publicly
 * here and privately when Node reconnects; closing that means dialling the
 * resolved IP directly and passing the hostname for SNI, which is more
 * machinery than a private trip planner warrants.
 */
export function assertPublicAddress(address: string): void {
  const version = isIP(address);
  if (version === 4) {
    assertPublicIPv4(address);
    return;
  }
  if (version === 6) {
    assertPublicIPv6(address);
    return;
  }
  throw new BlockedUrlError(`${address} is not an IP address`);
}

function assertPublicIPv4(address: string): void {
  const parts = address.split(".").map((p) => Number.parseInt(p, 10));
  const [a = 0, b = 0] = parts;

  const blocked =
    a === 0 || // "this network"
    a === 10 || // RFC1918
    a === 127 || // loopback
    (a === 100 && b >= 64 && b <= 127) || // CGNAT
    (a === 169 && b === 254) || // link-local, incl. cloud metadata
    (a === 172 && b >= 16 && b <= 31) || // RFC1918
    (a === 192 && b === 168) || // RFC1918
    (a === 192 && b === 0) || // IETF protocol assignments
    (a === 198 && (b === 18 || b === 19)) || // benchmarking
    a >= 224; // multicast and reserved

  if (blocked) throw new BlockedUrlError(`${address} is not a public address`);
}

function assertPublicIPv6(address: string): void {
  const lower = address.toLowerCase();

  // ::ffff:10.0.0.1 and friends are IPv4 wearing a hat.
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
  if (mapped?.[1]) {
    assertPublicIPv4(mapped[1]);
    return;
  }

  const blocked =
    lower === "::" || // unspecified
    lower === "::1" || // loopback
    /^fe[89ab]/.test(lower) || // fe80::/10 link-local
    /^f[cd]/.test(lower) || // fc00::/7 unique-local
    /^ff/.test(lower); // multicast

  if (blocked) throw new BlockedUrlError(`${address} is not a public address`);
}

/**
 * GETs a URL, following redirects by hand so every hop is re-checked.
 *
 * Letting fetch follow redirects itself would validate only the URL the user
 * pasted — a public host answering `302 Location: http://nexus-user:3000/…`
 * is the standard way past a check like this one, so the loop below is the
 * point of the whole function rather than an implementation detail.
 */
export async function safeFetch(
  rawUrl: string,
  options: SafeFetchOptions,
): Promise<SafeResponse> {
  let current: URL;
  try {
    current = new URL(rawUrl);
  } catch {
    throw new BlockedUrlError("not a URL");
  }

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    await assertFetchable(current);

    let res: Response;
    try {
      res = await fetch(current, {
        redirect: "manual",
        headers: {
          "user-agent": options.userAgent,
          accept: options.accept ?? "*/*",
          "accept-language": "en;q=0.9",
        },
        signal: AbortSignal.timeout(options.timeoutMs),
      });
    } catch (err) {
      throw new UpstreamError(
        `${current.host} is unreachable: ${String(err)}`,
        null,
      );
    }

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      if (!location) {
        throw new UpstreamError(`${res.status} without a Location`, res.status);
      }
      // Discard the body rather than read it: a redirect's body is never
      // wanted, and reading it would be the one path in here with no size cap
      // on it.
      await res.body?.cancel().catch(() => undefined);
      try {
        current = new URL(location, current);
      } catch {
        throw new BlockedUrlError("redirect to an unparseable URL");
      }
      continue;
    }

    if (!res.ok || !res.body) {
      throw new UpstreamError(`responded ${res.status}`, res.status);
    }

    return {
      url: current.toString(),
      contentType:
        res.headers.get("content-type") ?? "application/octet-stream",
      body: await readCapped(res.body, options.maxBytes),
    };
  }

  throw new UpstreamError(`more than ${MAX_REDIRECTS} redirects`, null);
}

/**
 * Reads at most `maxBytes`, then gives up on the stream.
 *
 * Content-Length is not consulted on purpose: it is a claim by the same server
 * we are defending against, and a chunked response does not carry one at all.
 */
async function readCapped(
  stream: ReadableStream<Uint8Array>,
  maxBytes: number,
): Promise<Buffer> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        throw new UpstreamError(`response exceeds ${maxBytes} bytes`, null);
      }
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }

  return Buffer.concat(chunks);
}
