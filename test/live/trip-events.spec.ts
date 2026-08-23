import { TripEventBus, type TripEvent } from "../../src/live/trip-events";

const EVENT: TripEvent = {
  type: "vote.changed",
  actorUserId: "alice",
  proposalId: "p1",
};

describe("TripEventBus", () => {
  let bus: TripEventBus;

  beforeEach(() => {
    bus = new TripEventBus();
  });

  it("delivers an event to every subscriber of that trip", () => {
    const a = jest.fn();
    const b = jest.fn();
    bus.subscribe("trip-1", a);
    bus.subscribe("trip-1", b);

    bus.emit("trip-1", EVENT);

    expect(a).toHaveBeenCalledWith(EVENT);
    expect(b).toHaveBeenCalledWith(EVENT);
  });

  it("does not leak an event into another trip", () => {
    const other = jest.fn();
    bus.subscribe("trip-2", other);

    bus.emit("trip-1", EVENT);

    expect(other).not.toHaveBeenCalled();
  });

  it("stops delivering once unsubscribed", () => {
    const listener = jest.fn();
    const unsubscribe = bus.subscribe("trip-1", listener);

    unsubscribe();
    bus.emit("trip-1", EVENT);

    expect(listener).not.toHaveBeenCalled();
    expect(bus.subscriberCount("trip-1")).toBe(0);
  });

  it("swallows a throwing subscriber so a completed mutation still returns", () => {
    // Every emit sits after the write it describes; a broken stream must not
    // turn a stored vote into a 500.
    bus.subscribe("trip-1", () => {
      throw new Error("client socket exploded");
    });

    expect(() => bus.emit("trip-1", EVENT)).not.toThrow();
  });
});
