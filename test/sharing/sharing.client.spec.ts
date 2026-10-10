import type { DelegationTokenService } from "@janikgeist/nexus-authz";
import type { Request } from "express";
import { SharingClient } from "../../src/sharing/sharing.client";

describe("SharingClient owner of record", () => {
  const authHeader = jest.fn(() => ({ authorization: "Bearer token" }));
  const tokens = { authHeader } as unknown as DelegationTokenService;
  let client: SharingClient;
  let fetchMock: jest.SpyInstance;

  beforeEach(() => {
    client = new SharingClient(tokens);
    fetchMock = jest
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(null, { status: 204 }));
  });

  afterEach(() => fetchMock.mockRestore());

  it("registers a trip's owner with a delegation token", async () => {
    await client.setResourceOwner("trip-1", "user-1");

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/internal\/resources\/owner$/);
    expect(init.method).toBe("PUT");
    expect(init.headers).toMatchObject({ authorization: "Bearer token" });
    expect(JSON.parse(init.body as string)).toEqual({
      resourceType: "trip",
      resourceId: "trip-1",
    });
    expect(authHeader).toHaveBeenCalledWith("nexus-sharing", {
      userId: "user-1",
    });
  });

  it("clears a trip's owner", async () => {
    await client.clearResourceOwner("trip-1");

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.method).toBe("DELETE");
    expect(JSON.parse(init.body as string)).toEqual({
      resourceType: "trip",
      resourceId: "trip-1",
    });
  });

  it("throws when nexus-sharing refuses", async () => {
    fetchMock.mockResolvedValue(new Response("nope", { status: 403 }));

    await expect(client.setResourceOwner("trip-1", "user-1")).rejects.toThrow(
      /nexus-sharing responded 403/,
    );
  });
});

describe("SharingClient.checkAccess", () => {
  const tokens = {
    authHeader: () => ({ authorization: "Bearer token" }),
  } as unknown as DelegationTokenService;
  const req = { headers: {} } as Request;
  let fetchMock: jest.SpyInstance;

  afterEach(() => fetchMock.mockRestore());

  it.each([403, 404])(
    "reads a %s as no share, not as a fault",
    async (status) => {
      fetchMock = jest
        .spyOn(globalThis, "fetch")
        .mockResolvedValue(new Response("{}", { status }));

      await expect(
        new SharingClient(tokens).checkAccess(req, "trip-1"),
      ).resolves.toBeNull();
    },
  );

  it("still throws on a server error", async () => {
    fetchMock = jest
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response("boom", { status: 500 }));

    await expect(
      new SharingClient(tokens).checkAccess(req, "trip-1"),
    ).rejects.toThrow(/nexus-sharing responded 500/);
  });
});

describe("SharingClient user-scoped calls", () => {
  const tokens = {} as unknown as DelegationTokenService;
  let fetchMock: jest.SpyInstance;

  beforeEach(() => {
    fetchMock = jest.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ items: [], nextCursor: null }), {
        status: 200,
      }),
    );
  });

  afterEach(() => fetchMock.mockRestore());

  it("relays the caller's access token, which nexus-sharing verifies", async () => {
    const req = {
      headers: {
        "x-auth-request-access-token": "caller-token",
        "x-auth-request-user": "user-1",
        "x-auth-request-groups": "role:ROLE_ADMIN",
      },
    } as unknown as Request;

    await new SharingClient(tokens).listGrantedTripIds(req);

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.headers).toMatchObject({
      "x-auth-request-access-token": "caller-token",
      "x-auth-request-user": "user-1",
    });
    // Roles are never relayed; nexus-sharing reads them from the token.
    expect(init.headers).not.toHaveProperty("x-auth-request-groups");
  });
});
