import { PoisonMessageError } from "@nexusofconstructs/messaging";
import type { MessageConsumers } from "@nexusofconstructs/messaging";
import {
  ShareRevocationsConsumer,
  toShareRevoked,
} from "../../src/trips/share-revocations.consumer";
import { TripAccessCache } from "../../src/trips/trip-access.cache";

describe("ShareRevocationsConsumer", () => {
  let cache: TripAccessCache;
  let consumer: ShareRevocationsConsumer;

  beforeEach(() => {
    cache = new TripAccessCache();
    consumer = new ShareRevocationsConsumer(
      { register: jest.fn() } as unknown as MessageConsumers,
      cache,
    );
    cache.set("trip-1", "member-1", { read: true, write: true });
    cache.set("trip-1", "member-2", { read: true, write: false });
  });

  it("drops the revoked member's cached trip access, and only theirs", () => {
    consumer.handle({
      resourceType: "trip",
      resourceId: "trip-1",
      userId: "member-1",
    });

    expect(cache.get("trip-1", "member-1")).toBeUndefined();
    expect(cache.get("trip-1", "member-2")).toEqual({
      read: true,
      write: false,
    });
  });

  it("ignores other resource types", () => {
    consumer.handle({
      resourceType: "room",
      resourceId: "trip-1",
      userId: "member-1",
    });

    expect(cache.get("trip-1", "member-1")).toBeDefined();
  });

  it("parks a message without the fields it needs", () => {
    expect(() => toShareRevoked({ resourceType: "trip" })).toThrow(
      PoisonMessageError,
    );
  });
});
