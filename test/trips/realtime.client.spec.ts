import { fakeServiceTokens } from "@nexusofconstructs/authz/testing";
import { RealtimeClient } from "../../src/realtime/realtime.client";

const tokens = fakeServiceTokens();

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
    client = new RealtimeClient(tokens);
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
        createdBy: "owner-1",
      });
    });

    it("sends this service's own token for nexus-realtime", async () => {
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
      expect(tokens.audienceOf(init.headers)).toBe("nexus-realtime");
      // The trip's owner is named in the body, from the trip record (TKT-125).
      expect(tokens.userTokenOf(init.headers)).toBeUndefined();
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
