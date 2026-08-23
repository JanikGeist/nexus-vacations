import { EventEmitter } from "node:events";
import { ForbiddenException, GoneException } from "@nestjs/common";
import type { Request, Response } from "express";
import { mockDeep, type DeepMockProxy } from "jest-mock-extended";
import { LiveController } from "../../src/live/live.controller";
import { LiveService } from "../../src/live/live.service";
import { PresenceRegistry } from "../../src/live/presence.registry";
import { TripEventBus } from "../../src/live/trip-events";
import { TripsService } from "../../src/trips/trips.service";
import type { Identity } from "../../src/authz/identity";

const TRIP = "11111111-1111-4111-8111-111111111111";

const ALICE: Identity = {
  userId: "alice",
  email: "alice@example.com",
  username: "Alice",
  roles: [],
};

/** Minimal express doubles — enough to capture the SSE frames and the close. */
function makeRequest(): Request & EventEmitter {
  return new EventEmitter() as Request & EventEmitter;
}

function makeResponse(): {
  res: Response;
  frames: string[];
  ended: () => boolean;
  headers: Record<string, string>;
} {
  const frames: string[] = [];
  const headers: Record<string, string> = {};
  let ended = false;
  const res = {
    setHeader: (k: string, v: string) => {
      headers[k.toLowerCase()] = v;
    },
    flushHeaders: () => {},
    write: (chunk: string) => {
      frames.push(chunk);
      return true;
    },
    end: () => {
      ended = true;
    },
  } as unknown as Response;
  return { res, frames, ended: () => ended, headers };
}

/** Pulls the parsed payloads of one SSE event type out of the raw frames. */
function framesOfType(frames: string[], type: string): unknown[] {
  return frames
    .filter((f) => f.startsWith(`event: ${type}\n`))
    .map((f) => JSON.parse(f.slice(f.indexOf("data: ") + 6).trim()));
}

describe("LiveController", () => {
  let trips: DeepMockProxy<TripsService>;
  let registry: PresenceRegistry;
  let bus: TripEventBus;
  let live: LiveService;
  let controller: LiveController;

  beforeEach(() => {
    jest.useFakeTimers();
    trips = mockDeep<TripsService>();
    trips.assertMember.mockResolvedValue({ owner: true, write: true });
    registry = new PresenceRegistry();
    bus = new TripEventBus();
    live = new LiveService(registry, bus);
    controller = new LiveController(trips, live, bus);
  });

  afterEach(() => {
    live.onModuleDestroy();
    jest.useRealTimers();
  });

  describe("stream", () => {
    it("refuses a non-member before writing anything", async () => {
      trips.assertMember.mockRejectedValue(new ForbiddenException());
      const { res, frames } = makeResponse();

      await expect(
        controller.stream(ALICE, makeRequest(), TRIP, res),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(frames).toEqual([]);
    });

    it("sends unbuffered event-stream headers", async () => {
      const { res, headers } = makeResponse();

      await controller.stream(ALICE, makeRequest(), TRIP, res);

      expect(headers["content-type"]).toBe("text/event-stream");
      expect(headers["cache-control"]).toContain("no-transform");
      expect(headers["x-accel-buffering"]).toBe("no");
    });

    it("opens with a connection id the client can heartbeat against", async () => {
      const { res, frames } = makeResponse();

      await controller.stream(ALICE, makeRequest(), TRIP, res);

      const [ready] = framesOfType(frames, "ready") as {
        connectionId: string;
        heartbeatMs: number;
      }[];
      expect(ready?.connectionId).toEqual(expect.any(String));
      expect(ready?.heartbeatMs).toBeGreaterThan(0);
      // That id is live presence, not just a token.
      expect(registry.connectionCount()).toBe(1);
    });

    it("delivers its own arrival, so the roster is never a round-trip behind", async () => {
      const { res, frames } = makeResponse();

      await controller.stream(ALICE, makeRequest(), TRIP, res);

      const [presence] = framesOfType(frames, "presence") as {
        members: { userId: string }[];
      }[];
      expect(presence?.members).toEqual([
        expect.objectContaining({ userId: "alice", username: "Alice" }),
      ]);
    });

    it("forwards a trip mutation to the open stream", async () => {
      const { res, frames } = makeResponse();
      await controller.stream(ALICE, makeRequest(), TRIP, res);

      bus.emit(TRIP, {
        type: "vote.changed",
        actorUserId: "bob",
        proposalId: "p1",
      });

      expect(framesOfType(frames, "vote.changed")).toEqual([
        { type: "vote.changed", actorUserId: "bob", proposalId: "p1" },
      ]);
    });

    it("drops presence and stops writing once the client disconnects", async () => {
      const { res, frames, ended } = makeResponse();
      const req = makeRequest();
      await controller.stream(ALICE, req, TRIP, res);

      req.emit("close");
      const after = frames.length;
      bus.emit(TRIP, { type: "trip.unlocked", actorUserId: "bob" });

      expect(ended()).toBe(true);
      expect(registry.connectionCount()).toBe(0);
      expect(frames).toHaveLength(after);
    });

    it("keeps the connection warm between events", async () => {
      const { res, frames } = makeResponse();
      await controller.stream(ALICE, makeRequest(), TRIP, res);

      jest.advanceTimersByTime(20_000);

      expect(frames.some((f) => f.startsWith(": keepalive"))).toBe(true);
    });

    it("closes a stream whose access has since been revoked", async () => {
      const { res, frames, ended } = makeResponse();
      await controller.stream(ALICE, makeRequest(), TRIP, res);
      trips.assertMember.mockRejectedValue(new ForbiddenException());

      jest.advanceTimersByTime(300_000);
      await Promise.resolve();
      await Promise.resolve();

      expect(framesOfType(frames, "revoked")).toHaveLength(1);
      expect(ended()).toBe(true);
      expect(registry.connectionCount()).toBe(0);
    });
  });

  describe("updatePresence", () => {
    it("moves the viewer's reported view", async () => {
      const { res, frames } = makeResponse();
      await controller.stream(ALICE, makeRequest(), TRIP, res);
      const [ready] = framesOfType(frames, "ready") as {
        connectionId: string;
      }[];

      controller.updatePresence(ALICE, TRIP, {
        connectionId: ready!.connectionId,
        view: { kind: "composing", id: "p1" },
      });

      expect(registry.snapshot(TRIP)[0]?.views).toEqual([
        { kind: "composing", id: "p1" },
      ]);
    });

    it("tells a client with a stale connection id to reopen the stream", () => {
      expect(() =>
        controller.updatePresence(ALICE, TRIP, {
          connectionId: "22222222-2222-4222-8222-222222222222",
          view: { kind: "trip" },
        }),
      ).toThrow(GoneException);
    });

    it("refuses a connection id belonging to someone else", async () => {
      const { res, frames } = makeResponse();
      await controller.stream(ALICE, makeRequest(), TRIP, res);
      const [ready] = framesOfType(frames, "ready") as {
        connectionId: string;
      }[];

      expect(() =>
        controller.updatePresence({ ...ALICE, userId: "mallory" }, TRIP, {
          connectionId: ready!.connectionId,
          view: { kind: "trip" },
        }),
      ).toThrow(GoneException);
    });
  });
});
