import {
  DelegationTokenService,
  resolveAuthzOptions,
} from "@janikgeist/nexus-authz";
import { RealtimeClient } from "../../src/realtime/realtime.client";

/** The JWT payload; signing and verifying are nexus-authz's concern. */
function decodePayload(token: string): Record<string, unknown> {
  const part = token.split(".")[1] ?? "";
  return JSON.parse(Buffer.from(part, "base64url").toString()) as Record<
    string,
    unknown
  >;
}

function mockFetchOnce(
  body: unknown,
  init: { ok?: boolean; status?: number } = {},
) {
  (global.fetch as jest.Mock).mockResolvedValueOnce({
    ok: init.ok ?? true,
    status: init.status ?? 200,
    json: async () => body,
    text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
  });
}

describe("RealtimeClient", () => {
  let client: RealtimeClient;

  beforeEach(() => {
    global.fetch = jest.fn();
    client = new RealtimeClient(
      new DelegationTokenService(
        resolveAuthzOptions({ serviceName: "nexus-vacations" }),
      ),
    );
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe("openRoom", () => {
    it("posts the source resource and returns the room", async () => {
      mockFetchOnce({ id: "room-1", title: "Sardinia" });

      await expect(
        client.openRoom({
          sourceType: "trip",
          sourceId: "trip-1",
          title: "Sardinia",
          createdBy: "owner-1",
        }),
      ).resolves.toEqual({ id: "room-1", title: "Sardinia" });

      const [url, init] = (global.fetch as jest.Mock).mock.calls[0] as [
        string,
        RequestInit,
      ];
      expect(url).toBe("http://nexus-realtime:3000/internal/rooms");
      expect(init.method).toBe("POST");
      expect(JSON.parse(init.body as string)).toEqual({
        sourceType: "trip",
        sourceId: "trip-1",
        title: "Sardinia",
      });
    });

    it("signs a delegation token naming this service", async () => {
      mockFetchOnce({ id: "room-1", title: null });

      await client.openRoom({
        sourceType: "trip",
        sourceId: "trip-1",
        title: "Sardinia",
        createdBy: "owner-1",
      });

      const [, init] = (global.fetch as jest.Mock).mock.calls[0] as [
        string,
        RequestInit,
      ];
      const headers = init.headers as Record<string, string>;
      const token = (headers["authorization"] ?? "").replace("Bearer ", "");
      const payload = decodePayload(token);

      expect(payload.caller).toBe("nexus-vacations");
      expect(payload.aud).toBe("nexus-realtime");
      // The creator travels as the token's sub, not in the body.
      expect(payload.sub).toBe("owner-1");
    });

    it("throws with the response text truncated", async () => {
      mockFetchOnce("x".repeat(500), { ok: false, status: 500 });

      await expect(
        client.openRoom({
          sourceType: "trip",
          sourceId: "trip-1",
          title: "Sardinia",
          createdBy: "owner-1",
        }),
      ).rejects.toThrow(/nexus-realtime responded 500/);
    });
  });

  describe("deleteRoom", () => {
    it("identifies the room by its source, never by room id", async () => {
      // The caller does not have to know the room id to close the room, which
      // is what keeps (sourceType, sourceId) the only key that matters.
      mockFetchOnce("", { status: 204 });

      await client.deleteRoom("trip", "trip-1");

      const [url, init] = (global.fetch as jest.Mock).mock.calls[0] as [
        string,
        RequestInit,
      ];
      expect(url).toBe("http://nexus-realtime:3000/internal/rooms");
      expect(init.method).toBe("DELETE");
      expect(JSON.parse(init.body as string)).toEqual({
        sourceType: "trip",
        sourceId: "trip-1",
      });
    });

    it("throws on a non-2xx", async () => {
      mockFetchOnce("nope", { ok: false, status: 502 });

      await expect(client.deleteRoom("trip", "trip-1")).rejects.toThrow(
        /nexus-realtime responded 502/,
      );
    });
  });
});
