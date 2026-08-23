import {
  BlockedUrlError,
  UpstreamError,
  assertFetchable,
  assertPublicAddress,
  safeFetch,
} from "../../src/link-preview/safe-fetch";

const lookup = jest.fn();
jest.mock("dns/promises", () => ({
  lookup: (host: string, opts: unknown) => lookup(host, opts),
}));

const OPTIONS = {
  maxBytes: 1024,
  timeoutMs: 1000,
  deadlineMs: 3000,
  userAgent: "test-agent",
};

/** A minimal stand-in for the fetch Response safeFetch actually reads. */
function response(
  body: string,
  init: { status?: number; headers?: Record<string, string> } = {},
): Response {
  const bytes = Buffer.from(body, "utf8");
  return {
    status: init.status ?? 200,
    ok: (init.status ?? 200) < 400,
    headers: new Headers(init.headers ?? { "content-type": "text/html" }),
    body: new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(bytes));
        controller.close();
      },
    }),
    arrayBuffer: async () => bytes,
  } as unknown as Response;
}

describe("assertPublicAddress", () => {
  it.each([
    "127.0.0.1",
    "10.0.0.5",
    "172.16.4.1",
    "172.31.255.254",
    "192.168.1.1",
    "169.254.169.254", // cloud metadata, the classic SSRF target
    "100.64.0.1",
    "0.0.0.0",
    "224.0.0.1",
    "::1",
    "::",
    "fe80::1",
    "fd00::1",
    "ff02::1", // multicast
    "::ffff:127.0.0.1", // IPv4 in an IPv6 coat
    "::ffff:7f00:1", // the same address as the URL parser rewrites it
    "::ffff:a9fe:a9fe", // ::ffff:169.254.169.254, cloud metadata
    "::7f00:1", // IPv4-compatible
    "2002:7f00:1::", // 6to4 carrying loopback
    "64:ff9b::7f00:1", // NAT64 carrying loopback
    "2001:db8::1", // documentation range
    "fe80::1%eth0", // zone id names an interface, never a public host
  ])("rejects %s", (address) => {
    expect(() => assertPublicAddress(address)).toThrow(BlockedUrlError);
  });

  it.each([
    "8.8.8.8",
    "1.1.1.1",
    "172.32.0.1",
    "2606:4700::1111",
    "2a00:1450:4001:82f::200e",
    "2002:0808:0808::", // 6to4 carrying a public address
  ])("allows %s", (address) => {
    expect(() => assertPublicAddress(address)).not.toThrow();
  });
});

describe("assertFetchable", () => {
  beforeEach(() => {
    lookup.mockReset();
    lookup.mockResolvedValue([{ address: "93.184.216.34" }]);
  });

  it.each(["file:///etc/passwd", "gopher://x/", "ftp://example.com/x"])(
    "rejects the scheme in %s",
    async (url) => {
      await expect(assertFetchable(new URL(url))).rejects.toThrow(
        BlockedUrlError,
      );
    },
  );

  it("rejects credentials in the URL", async () => {
    await expect(
      assertFetchable(new URL("https://user:pass@example.com/")),
    ).rejects.toThrow(BlockedUrlError);
  });

  it("rejects a non-web port", async () => {
    await expect(
      assertFetchable(new URL("http://example.com:3306/")),
    ).rejects.toThrow(BlockedUrlError);
  });

  it("rejects an internal service by name", async () => {
    lookup.mockResolvedValue([{ address: "172.18.0.4" }]);
    await expect(
      assertFetchable(new URL("http://nexus-user/")),
    ).rejects.toThrow(BlockedUrlError);
  });

  it("rejects a name that resolves to both a public and a private address", async () => {
    lookup.mockResolvedValue([
      { address: "93.184.216.34" },
      { address: "127.0.0.1" },
    ]);
    await expect(
      assertFetchable(new URL("https://mixed.test/")),
    ).rejects.toThrow(BlockedUrlError);
  });

  it("rejects a bracketed IPv6 loopback literal", async () => {
    await expect(assertFetchable(new URL("http://[::1]/"))).rejects.toThrow(
      BlockedUrlError,
    );
  });

  /**
   * These go through `new URL` on purpose. The parser re-serialises
   * `[::ffff:127.0.0.1]` to `[::ffff:7f00:1]`, so a check written against the
   * dotted-quad spelling never fires in production no matter what a direct
   * unit test of it says.
   */
  it.each([
    "http://[::ffff:127.0.0.1]/",
    "http://[::ffff:169.254.169.254]/",
    "http://[::ffff:172.20.0.5]/",
    "http://[::7f00:1]/",
    "http://[2002:7f00:1::]/",
  ])("rejects %s as the URL parser rewrites it", async (url) => {
    await expect(assertFetchable(new URL(url))).rejects.toThrow(
      BlockedUrlError,
    );
  });

  it("allows an ordinary public host", async () => {
    await expect(
      assertFetchable(new URL("https://example.com/page")),
    ).resolves.toBeUndefined();
  });
});

describe("safeFetch", () => {
  const fetchMock = jest.fn();

  beforeEach(() => {
    lookup.mockReset();
    lookup.mockResolvedValue([{ address: "93.184.216.34" }]);
    fetchMock.mockReset();
    global.fetch = fetchMock as unknown as typeof fetch;
  });

  it("returns the body and the final URL", async () => {
    fetchMock.mockResolvedValue(response("<html>hi</html>"));

    const res = await safeFetch("https://example.com/page", OPTIONS);

    expect(res.body.toString("utf8")).toBe("<html>hi</html>");
    expect(res.url).toBe("https://example.com/page");
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ redirect: "manual" });
  });

  /**
   * The reason redirects are followed by hand. A host that passes the check
   * can still point at the private network on the next hop, and fetch's own
   * redirect following would never re-run the check.
   */
  it("re-checks every redirect hop", async () => {
    lookup.mockImplementation(async (host: string) =>
      host === "evil.test"
        ? [{ address: "93.184.216.34" }]
        : [{ address: "127.0.0.1" }],
    );
    fetchMock.mockResolvedValue(
      response("", {
        status: 302,
        headers: { location: "http://nexus-user/api/user/admin/users" },
      }),
    );

    await expect(safeFetch("https://evil.test/", OPTIONS)).rejects.toThrow(
      BlockedUrlError,
    );
  });

  it("gives up after too many redirects", async () => {
    fetchMock.mockResolvedValue(
      response("", {
        status: 302,
        headers: { location: "https://example.com/next" },
      }),
    );

    await expect(safeFetch("https://example.com/", OPTIONS)).rejects.toThrow(
      UpstreamError,
    );
    // Asserted, or the test would also pass with the limit set to zero — and
    // a limit of zero would break every site that redirects to https.
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  /** One hop of redirect is ordinary; http -> https does it. */
  it("follows a redirect to a public host", async () => {
    fetchMock
      .mockResolvedValueOnce(
        response("", {
          status: 301,
          headers: { location: "https://example.com/moved" },
        }),
      )
      .mockResolvedValueOnce(response("<html>ok</html>"));

    const res = await safeFetch("http://example.com/", OPTIONS);

    expect(res.url).toBe("https://example.com/moved");
    expect(res.body.toString("utf8")).toBe("<html>ok</html>");
  });

  /**
   * Content-Length is never consulted, so the cap has to hold against a server
   * that simply keeps sending. This one lies about the length as well.
   */
  it("stops reading past maxBytes", async () => {
    fetchMock.mockResolvedValue(
      response("x".repeat(2048), {
        headers: { "content-type": "text/html", "content-length": "10" },
      }),
    );

    await expect(safeFetch("https://example.com/", OPTIONS)).rejects.toThrow(
      /exceeds 1024 bytes/,
    );
  });

  /**
   * A modern page's app shell routinely runs to megabytes, and only its
   * `<head>` is ever read — failing on size would lose previews for pages
   * that unfurl perfectly well from their first few kilobytes.
   */
  it("truncates instead of failing when asked to", async () => {
    fetchMock.mockResolvedValue(response("x".repeat(4096)));

    const res = await safeFetch("https://example.com/", {
      ...OPTIONS,
      onOversize: "truncate",
    });

    expect(res.body.byteLength).toBe(OPTIONS.maxBytes);
  });

  it("reports a non-2xx as an upstream error", async () => {
    fetchMock.mockResolvedValue(response("nope", { status: 403 }));

    await expect(safeFetch("https://example.com/", OPTIONS)).rejects.toThrow(
      UpstreamError,
    );
  });

  it("never dials a blocked URL", async () => {
    await expect(safeFetch("file:///etc/passwd", OPTIONS)).rejects.toThrow(
      BlockedUrlError,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
