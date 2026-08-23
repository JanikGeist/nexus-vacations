import { LiveService } from "../../src/live/live.service";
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

  const join = (connectionId: string, userId: string): void =>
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
});
