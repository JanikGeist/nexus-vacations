import { UnauthorizedException } from "@nestjs/common";
import type { Request } from "express";
import { fakeServiceTokens } from "@nexusofconstructs/authz/testing";
import { SharingClient } from "../../src/sharing/sharing.client";

describe("SharingClient owner of record", () => {
  const tokens = fakeServiceTokens();
  let client: SharingClient;
  let fetchMock: jest.SpyInstance;

  beforeEach(() => {
    client = new SharingClient(tokens);
    fetchMock = jest
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(null, { status: 204 }));
  });

  afterEach(() => fetchMock.mockRestore());

  it("registers a trip's owner with this service's own token", async () => {
    await client.setResourceOwner("trip-1", "user-1");

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/internal\/resources\/owner$/);
    expect(init.method).toBe("PUT");
    expect(tokens.audienceOf(init.headers)).toBe("nexus-sharing");
    expect(tokens.userTokenOf(init.headers)).toBeUndefined();
    expect(JSON.parse(init.body as string)).toEqual({
      resourceType: "trip",
      resourceId: "trip-1",
      ownerUserId: "user-1",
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

  it("ends every share on a trip in one call with its own token", async () => {
    await client.revokeAllForTrip("trip-1");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/internal\/resources\/shares$/);
    expect(init.method).toBe("DELETE");
    expect(tokens.audienceOf(init.headers)).toBe("nexus-sharing");
    expect(tokens.userTokenOf(init.headers)).toBeUndefined();
    expect(JSON.parse(init.body as string)).toEqual({
      resourceType: "trip",
      resourceId: "trip-1",
    });
  });
});

describe("SharingClient.checkAccess", () => {
  const tokens = fakeServiceTokens();
  const req = {
    headers: { "x-auth-request-access-token": "caller-token" },
  } as unknown as Request;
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
  const tokens = fakeServiceTokens();
  let fetchMock: jest.SpyInstance;

  beforeEach(() => {
    fetchMock = jest.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ items: [], nextCursor: null }), {
        status: 200,
      }),
    );
  });

  afterEach(() => fetchMock.mockRestore());

  it("acts as the caller with their token, exchanged for nexus-sharing", async () => {
    const req = {
      headers: {
        "x-auth-request-access-token": "caller-token",
        "x-auth-request-user": "user-1",
        "x-auth-request-groups": "role:ROLE_ADMIN",
      },
    } as unknown as Request;

    await new SharingClient(tokens).listGrantedTripIds(req);

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(tokens.audienceOf(init.headers)).toBe("nexus-sharing");
    expect(tokens.userTokenOf(init.headers)).toBe("caller-token");
    // Nothing else is relayed: nexus-sharing takes the user from the token.
    expect(Object.keys(init.headers as object)).toEqual(["authorization"]);
  });

  it("refuses to act for a request that carries no user token", async () => {
    await expect(
      new SharingClient(tokens).listGrantedTripIds({
        headers: {},
      } as unknown as Request),
    ).rejects.toThrow(UnauthorizedException);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("SharingClient: whose authority each call carries", () => {
  const tokens = fakeServiceTokens();
  const req = {
    headers: { "x-auth-request-access-token": "caller-token" },
  } as unknown as Request;
  const TRIP = "trip-1";
  const SHARE = "share-1";
  let fetchMock: jest.SpyInstance;

  beforeEach(() => {
    // A body every call can read; what matters here is the first request's headers.
    fetchMock = jest
      .spyOn(globalThis, "fetch")
      .mockImplementation(
        async () =>
          new Response(
            JSON.stringify({ items: [], nextCursor: null, permissions: {} }),
            { status: 200 },
          ),
      );
  });

  afterEach(() => fetchMock.mockRestore());

  const sentHeaders = (): HeadersInit | undefined =>
    (fetchMock.mock.calls[0] as [string, RequestInit])[1].headers;

  it.each<[string, (c: SharingClient) => Promise<unknown>]>([
    ["checkAccess", (c) => c.checkAccess(req, TRIP)],
    ["listGrantedTripIds", (c) => c.listGrantedTripIds(req)],
    ["listMembersAsUser", (c) => c.listMembersAsUser(req, TRIP)],
    ["getShare", (c) => c.getShare(req, SHARE)],
    ["revokeShare", (c) => c.revokeShare(req, SHARE)],
  ])("%s acts as the caller (their token, exchanged)", async (_name, call) => {
    await call(new SharingClient(tokens)).catch(() => undefined);

    expect(fetchMock).toHaveBeenCalled();
    expect(tokens.audienceOf(sentHeaders())).toBe("nexus-sharing");
    expect(tokens.userTokenOf(sentHeaders())).toBe("caller-token");
  });

  it("listMembersAsService uses this service's own token", async () => {
    await new SharingClient(tokens)
      .listMembersAsService(TRIP)
      .catch(() => undefined);

    expect(tokens.audienceOf(sentHeaders())).toBe("nexus-sharing");
    expect(tokens.userTokenOf(sentHeaders())).toBeUndefined();
  });
});
