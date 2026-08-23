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
  /** Budget for one hop. */
  timeoutMs: number;
  /**
   * Budget for the whole call, redirects included. Without it `timeoutMs` is
   * per-hop and multiplies by the redirect limit.
   */
  deadlineMs: number;
  userAgent: string;
  /** Value for the Accept header. */
  accept?: string;
  /**
   * What to do with a body that runs past `maxBytes`. HTML wants "truncate":
   * only the `<head>` is ever read, and a modern page's app shell routinely
   * runs to megabytes, so failing on size would lose previews for pages that
   * unfurl perfectly well from their first few kilobytes. Images want the
   * default "error" — half an image is not an image.
   */
  onOversize?: "error" | "truncate";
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

/**
 * IPv6 is an allowlist, not a denylist — the opposite of the IPv4 rule above,
 * and deliberately so.
 *
 * Matching on the address's *text* does not work: the URL parser re-serialises
 * `[::ffff:127.0.0.1]` to `[::ffff:7f00:1]`, so a rule looking for a dotted
 * quad never fires and loopback sails through. The same trick has several
 * spellings — IPv4-compatible `::7f00:1`, 6to4 `2002:7f00:1::`, NAT64
 * `64:ff9b::7f00:1` — and enumerating them is a losing game.
 *
 * Everything routable on the public internet is global unicast, `2000::/3`.
 * Requiring that, and decoding the two embedded-IPv4 ranges that live inside
 * it, refuses all of the above by construction rather than by pattern.
 */
function assertPublicIPv6(address: string): void {
  const bytes = ipv6Bytes(address);
  if (!bytes) {
    throw new BlockedUrlError(`${address} is not a usable IPv6 address`);
  }

  const [b0 = 0, b1 = 0, b2 = 0, b3 = 0] = bytes;

  if ((b0 & 0xe0) !== 0x20) {
    // Catches loopback, unspecified, link-local, unique-local, multicast, and
    // every IPv4-in-IPv6 encoding whose prefix is not global unicast.
    throw new BlockedUrlError(`${address} is not a global unicast address`);
  }

  // 2001:db8::/32 — reserved for documentation, never routed.
  if (b0 === 0x20 && b1 === 0x01 && b2 === 0x0d && b3 === 0xb8) {
    throw new BlockedUrlError(`${address} is a documentation address`);
  }

  // 2002::/16 — 6to4 carries an IPv4 address in the next four bytes, and it
  // is that address the packet actually reaches.
  if (b0 === 0x20 && b1 === 0x02) {
    assertPublicIPv4(bytes.slice(2, 6).join("."));
  }
}

/**
 * Expands an IPv6 address to its sixteen bytes, or null if it will not parse.
 *
 * Node has no built-in for this, and the decision above has to be numeric:
 * every string-level shortcut is what the compressed and mapped forms exist to
 * defeat.
 */
function ipv6Bytes(address: string): number[] | null {
  // A zone id ("fe80::1%eth0") names an interface, never a public host.
  if (address.includes("%")) return null;

  const halves = address.split("::");
  if (halves.length > 2) return null;

  const parse = (part: string): number[] | null => {
    if (part === "") return [];
    const bytes: number[] = [];

    for (const group of part.split(":")) {
      // A trailing dotted quad ("::ffff:127.0.0.1") occupies the last four
      // bytes; it is the only place a "." may appear.
      if (group.includes(".")) {
        const octets = group.split(".");
        if (octets.length !== 4) return null;
        for (const octet of octets) {
          const value = Number(octet);
          if (!Number.isInteger(value) || value < 0 || value > 255) return null;
          bytes.push(value);
        }
        continue;
      }

      if (!/^[0-9a-fA-F]{1,4}$/.test(group)) return null;
      const value = Number.parseInt(group, 16);
      bytes.push(value >> 8, value & 0xff);
    }

    return bytes;
  };

  const head = parse(halves[0] ?? "");
  const tail = halves.length === 2 ? parse(halves[1] ?? "") : [];
  if (!head || !tail) return null;

  if (halves.length === 1) return head.length === 16 ? head : null;

  const gap = 16 - head.length - tail.length;
  if (gap < 0) return null;
  return [...head, ...new Array<number>(gap).fill(0), ...tail];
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

  // One deadline for the whole call, combined with a per-hop timeout. A fresh
  // per-hop signal on its own would let a chain of slow-but-not-timing-out
  // redirects hold the caller for timeoutMs * MAX_REDIRECTS.
  const deadline = AbortSignal.timeout(options.deadlineMs);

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
        signal: AbortSignal.any([
          deadline,
          AbortSignal.timeout(options.timeoutMs),
        ]),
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
      body: await readCapped(
        res.body,
        options.maxBytes,
        options.onOversize ?? "error",
      ),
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
  onOversize: "error" | "truncate",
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
        if (onOversize === "error") {
          throw new UpstreamError(`response exceeds ${maxBytes} bytes`, null);
        }
        // Keep the part that fits and stop pulling. The cap still holds — the
        // point of it is bounding memory, not rejecting large pages.
        chunks.push(value.subarray(0, value.byteLength - (total - maxBytes)));
        break;
      }

      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }

  return Buffer.concat(chunks);
}
