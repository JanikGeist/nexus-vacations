import { fakeServiceTokens } from "@nexusofconstructs/authz/testing";
import { FilesClient } from "../../src/files/files.client";

const tokens = fakeServiceTokens();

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
    const client = new FilesClient(tokens);

    await client.describe(ID).catch(() => undefined);
    await client.stream(ID).catch(() => undefined);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const [url, init] of fetchMock.mock.calls) {
      expect(String(url)).toContain(`/internal/files/${ID}`);
      expect(tokens.audienceOf(init?.headers)).toBe("nexus-files");
    }
  });
});
