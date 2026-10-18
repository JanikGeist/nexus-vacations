import {
  DelegationTokenService,
  resolveAuthzOptions,
} from "@janikgeist/nexus-authz";
import { FilesClient } from "../../src/files/files.client";

/** The claims of the delegation token a request was sent with. */
function claimsOf(init: RequestInit | undefined): Record<string, unknown> {
  const headers = (init?.headers ?? {}) as Record<string, string>;
  const auth = headers["authorization"] ?? headers["Authorization"] ?? "";
  const payload = auth.slice(7).split(".")[1] ?? "";
  return JSON.parse(Buffer.from(payload, "base64url").toString()) as Record<
    string,
    unknown
  >;
}

function tokensFor(serviceName: string): DelegationTokenService {
  return new DelegationTokenService(
    resolveAuthzOptions({
      serviceName,
      secret: "test-secret-at-least-32-bytes-long!!",
      issuer: "http://auth.test",
    }),
  );
}

describe("FilesClient", () => {
  const ID = "f1f1f1f1-f1f1-4f1f-8f1f-f1f1f1f1f1f1";
  afterEach(() => jest.restoreAllMocks());

  it("addresses every token to nexus-files", async () => {
    const fetchMock = jest.spyOn(global, "fetch").mockImplementation(
      async () =>
        new Response("{}", {
          status: 200,
          headers: { "content-type": "image/png" },
        }),
    );
    const client = new FilesClient(tokensFor("nexus-vacations"));

    await client.describe(ID).catch(() => undefined);
    await client.stream(ID).catch(() => undefined);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const [url, init] of fetchMock.mock.calls) {
      expect(String(url)).toContain(`/internal/files/${ID}`);
      expect(claimsOf(init)["aud"]).toBe("nexus-files");
    }
  });
});
