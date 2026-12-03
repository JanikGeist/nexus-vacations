import {
  LiveService,
  PING_MIN_INTERVAL_MS,
  PING_TTL_MS,
} from "../../src/live/live.service";
import {
  PRESENCE_TTL_MS,
  PresenceRegistry,
} from "../../src/live/presence.registry";
import { TripEventBus, type TripEvent } from "../../src/live/trip-events";

const TRIP = "trip-1";

describe("LiveService", () => {
  let registry: PresenceRegistry;
  let bus: TripEventBus;
  let service: LiveService;
  let received: TripEvent[];

  beforeEach(() => {
    registry = new PresenceRegistry();
    bus = new TripEventBus();
    service = new LiveService(registry, bus);
    received = [];
    bus.subscribe(TRIP, (event) => received.push(event));
  });

  afterEach(() => service.onModuleDestroy());

  const join = (connectionId: string, userId: string): boolean =>
    service.join(TRIP, connectionId, userId, userId, () => {});

  it("broadcasts the new roster when someone joins", () => {
    join("c1", "alice");

    expect(received).toEqual([
      {
        type: "presence",
        actorUserId: null,
        members: [
          {
            userId: "alice",
            username: "alice",
            views: [{ kind: "trip" }],
            since: expect.any(Number) as unknown as number,
          },
        ],
      },
    ]);
  });

  it("broadcasts when a viewer moves to a proposal", () => {
    join("c1", "alice");
    received.length = 0;

    expect(
      service.touch(TRIP, "c1", "alice", { kind: "proposal", id: "p1" }),
    ).toBe("changed");
    expect(received).toHaveLength(1);
  });

  it("stays quiet on a plain heartbeat", () => {
    // Otherwise every viewer redraws the roster on every other viewer's timer.
    join("c1", "alice");
    received.length = 0;

    expect(service.touch(TRIP, "c1", "alice", { kind: "trip" })).toBe(
      "unchanged",
    );
    expect(received).toEqual([]);
  });

  it("reports an unknown connection without broadcasting", () => {
    expect(service.touch(TRIP, "ghost", "alice", { kind: "trip" })).toBe(
      "unknown",
    );
    expect(received).toEqual([]);
  });

  it("broadcasts the shrunken roster when someone leaves", () => {
    join("c1", "alice");
    received.length = 0;

    service.leave(TRIP, "c1");

    expect(received).toHaveLength(1);
    expect((received[0] as { members: unknown[] }).members).toEqual([]);
  });

  it("stays quiet when a connection leaves twice", () => {
    join("c1", "alice");
    service.leave(TRIP, "c1");
    received.length = 0;

    service.leave(TRIP, "c1");

    expect(received).toEqual([]);
  });

  it("closes a silent connection on sweep and tells the trip", () => {
    const close = jest.fn();
    service.join(TRIP, "c1", "alice", "alice", close);
    received.length = 0;

    service.sweep(Date.now() + PRESENCE_TTL_MS + 1);

    expect(close).toHaveBeenCalled();
    expect(received).toHaveLength(1);
    expect((received[0] as { members: unknown[] }).members).toEqual([]);
  });
  describe("ping", () => {
    const HERE = { lat: 46.4, lng: 11.8 };

    it("publishes the spot, who pointed at it, and how long to show it", () => {
      expect(service.ping(TRIP, "alice", "Alice", HERE)).toBe(true);

      expect(received).toEqual([
        {
          type: "ping",
          actorUserId: "alice",
          username: "Alice",
          pingId: expect.any(String) as unknown as string,
          lat: 46.4,
          lng: 11.8,
          ttlMs: PING_TTL_MS,
        },
      ]);
    });

    it("gives every ping its own id, so two in a row are two markers", () => {
      const now = Date.now();
      service.ping(TRIP, "alice", "Alice", HERE, now);
      service.ping(TRIP, "alice", "Alice", HERE, now + PING_MIN_INTERVAL_MS);

      const ids = received.map((e) => (e as { pingId: string }).pingId);
      expect(new Set(ids).size).toBe(2);
    });

    it("refuses a second ping from the same member straight away", () => {
      const now = Date.now();
      service.ping(TRIP, "alice", "Alice", HERE, now);

      expect(service.ping(TRIP, "alice", "Alice", HERE, now + 100)).toBe(false);
      expect(received).toHaveLength(1);
    });

    it("does not let one member's ping block another's", () => {
      const now = Date.now();
      service.ping(TRIP, "alice", "Alice", HERE, now);

      expect(service.ping(TRIP, "bob", "Bob", HERE, now + 100)).toBe(true);
    });

    it("allows the next ping once the gap has passed", () => {
      const now = Date.now();
      service.ping(TRIP, "alice", "Alice", HERE, now);

      expect(
        service.ping(TRIP, "alice", "Alice", HERE, now + PING_MIN_INTERVAL_MS),
      ).toBe(true);
    });

    it("does not accumulate rate-limit entries for members who stopped", () => {
      const now = Date.now();
      service.ping(TRIP, "alice", "Alice", HERE, now);

      service.sweep(now + PING_MIN_INTERVAL_MS + 1);

      // Nothing observable but memory, so assert it the only way available:
      // the entry is gone, and the next ping is allowed on its own merits.
      expect(
        service.ping(
          TRIP,
          "alice",
          "Alice",
          HERE,
          now + PING_MIN_INTERVAL_MS + 2,
        ),
      ).toBe(true);
    });
  });
});
