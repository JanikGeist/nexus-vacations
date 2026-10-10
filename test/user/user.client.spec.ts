import {
  DelegationTokenService,
  resolveAuthzOptions,
} from "@janikgeist/nexus-authz";
import { UserClient } from "../../src/user/user.client";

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

describe("UserClient", () => {
  afterEach(() => jest.restoreAllMocks());

  it("asks nexus-user with a token addressed to it", async () => {
    const fetchMock = jest
      .spyOn(global, "fetch")
      .mockResolvedValue(
        new Response(JSON.stringify({ username: "alice" }), { status: 200 }),
      );

    await new UserClient(tokensFor("nexus-vacations")).findUsername("sub-1");

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toMatch(/\/internal\/users\/sub-1$/);
    expect(claimsOf(init)["aud"]).toBe("nexus-user");
  });
});
