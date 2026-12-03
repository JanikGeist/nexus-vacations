import {
  PRESENCE_TTL_MS,
  PresenceRegistry,
} from "../../src/live/presence.registry";

const TRIP = "trip-1";
const T0 = 1_000_000;

describe("PresenceRegistry", () => {
  let registry: PresenceRegistry;
  let closed: string[];

  const join = (
    connectionId: string,
    userId: string,
    username = userId,
    now = T0,
  ): boolean =>
    registry.join(
      TRIP,
      connectionId,
      userId,
      username,
      () => closed.push(connectionId),
      now,
    );

  beforeEach(() => {
    registry = new PresenceRegistry();
    closed = [];
  });

  it("closeAll ends every stream and refuses later ones", () => {
    join("c1", "alice");
    registry.closeAll();

    expect(closed).toEqual(["c1"]);
    expect(join("c2", "bob")).toBe(false);
    expect(registry.snapshot(TRIP).map((m) => m.userId)).toEqual(["alice"]);
  });

  it("reports a joined member as viewing the trip", () => {
    join("c1", "alice");

    expect(registry.snapshot(TRIP)).toEqual([
      {
        userId: "alice",
        username: "alice",
        views: [{ kind: "trip" }],
        since: T0,
      },
    ]);
  });

  it("returns an empty roster for a trip nobody is in", () => {
    expect(registry.snapshot("nobody-here")).toEqual([]);
  });

  it("collapses a member's tabs into one entry carrying both views", () => {
    join("c1", "alice", "alice", T0);
    join("c2", "alice", "alice", T0 + 5_000);
    registry.touch(
      TRIP,
      "c2",
      "alice",
      { kind: "proposal", id: "p1" },
      T0 + 6_000,
    );

    const [alice] = registry.snapshot(TRIP);
    expect(registry.snapshot(TRIP)).toHaveLength(1);
    // Freshest tab first — that is the one a "looking at" label should show.
    expect(alice?.views).toEqual([
      { kind: "proposal", id: "p1" },
      { kind: "trip" },
    ]);
    // ...but they have been here since the earlier tab opened.
    expect(alice?.since).toBe(T0);
  });

  it("does not list the same view twice for two tabs on the same thing", () => {
    join("c1", "alice");
    join("c2", "alice");

    expect(registry.snapshot(TRIP)[0]?.views).toEqual([{ kind: "trip" }]);
  });

  it("keeps a member present while any of their tabs remains", () => {
    join("c1", "alice");
    join("c2", "alice");

    registry.leave(TRIP, "c1");

    expect(registry.snapshot(TRIP)).toHaveLength(1);
  });

  describe("touch", () => {
    beforeEach(() => join("c1", "alice"));

    it("reports a plain heartbeat as unchanged", () => {
      expect(registry.touch(TRIP, "c1", "alice", { kind: "trip" })).toBe(
        "unchanged",
      );
    });

    it("reports a moved view as changed", () => {
      expect(
        registry.touch(TRIP, "c1", "alice", { kind: "comments", id: "p1" }),
      ).toBe("changed");
    });

    it("treats a re-report of the same scoped view as unchanged", () => {
      const view = { kind: "comments", id: "p1" } as const;
      registry.touch(TRIP, "c1", "alice", view);

      expect(registry.touch(TRIP, "c1", "alice", view)).toBe("unchanged");
    });

    it("refuses a connection claimed by a different user", () => {
      expect(registry.touch(TRIP, "c1", "mallory", { kind: "trip" })).toBe(
        "unknown",
      );
    });

    it("refuses an unknown connection", () => {
      expect(registry.touch(TRIP, "nope", "alice", { kind: "trip" })).toBe(
        "unknown",
      );
    });
  });

  describe("sweep", () => {
    it("keeps connections that heartbeat inside the TTL", () => {
      join("c1", "alice", "alice", T0);
      registry.touch(TRIP, "c1", "alice", undefined, T0 + PRESENCE_TTL_MS);

      expect(registry.sweep(T0 + PRESENCE_TTL_MS + 1)).toEqual([]);
      expect(registry.connectionCount()).toBe(1);
    });

    it("evicts a silent connection, closes it, and names the trip", () => {
      join("c1", "alice", "alice", T0);

      expect(registry.sweep(T0 + PRESENCE_TTL_MS + 1)).toEqual([TRIP]);
      expect(registry.connectionCount()).toBe(0);
      // Closing the response is what makes the client reconnect and re-join.
      expect(closed).toEqual(["c1"]);
    });

    it("evicts only the stale tab of a member who has a live one", () => {
      join("c1", "alice", "alice", T0);
      join("c2", "alice", "alice", T0 + PRESENCE_TTL_MS);

      registry.sweep(T0 + PRESENCE_TTL_MS + 1);

      expect(closed).toEqual(["c1"]);
      expect(registry.snapshot(TRIP)).toHaveLength(1);
    });

    it("is safe when an evicted connection's close handler calls back into leave", () => {
      registry.join(
        TRIP,
        "c1",
        "alice",
        "alice",
        () => registry.leave(TRIP, "c1"),
        T0,
      );

      expect(() => registry.sweep(T0 + PRESENCE_TTL_MS + 1)).not.toThrow();
      expect(registry.connectionCount()).toBe(0);
    });
  });
});
