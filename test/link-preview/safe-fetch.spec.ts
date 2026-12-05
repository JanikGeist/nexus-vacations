import * as shared from "@nexusofconstructs/http/safe-fetch";
import {
  BlockedUrlError,
  UpstreamError,
  safeFetch,
} from "../../src/link-preview/safe-fetch";

/**
 * The SSRF protection itself (redirect re-checks, address pinning against DNS
 * rebinding, size and time caps) is tested in nexus-packages. These tests pin
 * what the adapter adds: the headers and that a non-2xx is an error.
 */
jest.mock("@nexusofconstructs/http/safe-fetch", () => {
  const actual = jest.requireActual<typeof shared>(
    "@nexusofconstructs/http/safe-fetch",
  );
  return { ...actual, safeFetch: jest.fn() };
});
const sharedSafeFetch = shared.safeFetch as jest.MockedFunction<
  typeof shared.safeFetch
>;

const OPTIONS = {
  maxBytes: 1024,
  timeoutMs: 1000,
  deadlineMs: 3000,
  userAgent: "test-agent",
};

function response(
  status: number,
  body = "<html>hi</html>",
): shared.SafeFetchResponse {
  return {
    url: "https://example.com/final",
    status,
    ok: status >= 200 && status < 300,
    headers: {},
    contentType: "text/html",
    body: Buffer.from(body),
  };
}

describe("safeFetch (link preview)", () => {
  beforeEach(() => sharedSafeFetch.mockReset());

  it("passes the limits and browser-like headers to the shared fetch", async () => {
    sharedSafeFetch.mockResolvedValue(response(200));

    const res = await safeFetch("https://example.com/", {
      ...OPTIONS,
      accept: "image/*",
      onOversize: "truncate",
    });

    expect(res).toEqual({
      url: "https://example.com/final",
      contentType: "text/html",
      body: Buffer.from("<html>hi</html>"),
    });
    expect(sharedSafeFetch).toHaveBeenCalledWith("https://example.com/", {
      maxBytes: 1024,
      timeoutMs: 1000,
      deadlineMs: 3000,
      onOversize: "truncate",
      headers: {
        "user-agent": "test-agent",
        accept: "image/*",
        "accept-language": "en;q=0.9",
      },
    });
  });

  it("reports a non-2xx as an upstream error with its status", async () => {
    sharedSafeFetch.mockResolvedValue(response(403, "nope"));

    await expect(safeFetch("https://example.com/", OPTIONS)).rejects.toEqual(
      expect.objectContaining({ name: "UpstreamError", status: 403 }),
    );
  });

  /** The service tells the two apart with instanceof, so they must be the shared classes. */
  it("re-exports the shared error classes", () => {
    expect(BlockedUrlError).toBe(shared.BlockedUrlError);
    expect(UpstreamError).toBe(shared.UpstreamError);
  });

  it("lets a refusal through unchanged", async () => {
    sharedSafeFetch.mockRejectedValue(
      new shared.BlockedUrlError("127.0.0.1 is not a public address"),
    );

    await expect(
      safeFetch("http://127.0.0.1/", OPTIONS),
    ).rejects.toBeInstanceOf(BlockedUrlError);
  });
});
