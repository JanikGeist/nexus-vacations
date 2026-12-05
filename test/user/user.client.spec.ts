import { fakeServiceTokens } from "@nexusofconstructs/authz/testing";
import { UserClient } from "../../src/user/user.client";

const tokens = fakeServiceTokens();

describe("UserClient", () => {
  afterEach(() => jest.restoreAllMocks());

  it("asks nexus-user with a token addressed to it", async () => {
    const fetchMock = jest
      .spyOn(global, "fetch")
      .mockResolvedValue(
        new Response(JSON.stringify({ username: "alice" }), { status: 200 }),
      );

    await new UserClient(tokens).findUsername("sub-1");

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toMatch(/\/internal\/users\/sub-1$/);
    expect(tokens.audienceOf(init?.headers)).toBe("nexus-user");
  });
});
