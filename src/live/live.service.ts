import { Injectable, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import {
  PresenceRegistry,
  type PresenceView,
  type TouchResult,
} from "./presence.registry";
import { TripEventBus } from "./trip-events";

/** How often stale connections are reaped. A third of the TTL. */
const SWEEP_INTERVAL_MS = 15_000;

/** How long a ping stays on everyone's map. */
export const PING_TTL_MS = 30_000;

/**
 * Minimum gap between one member's pings.
 *
 * A ping costs nothing to send and shows up on every screen in the trip, so
 * this is the whole defence against one person covering the map — deliberately
 * short enough that pointing at three places in a row still feels immediate.
 */
export const PING_MIN_INTERVAL_MS = 1_000;

/**
 * Owns the one piece of state PresenceRegistry deliberately does not: the
 * timer. Also the single place presence changes turn into bus events, so no
 * call site can mutate the roster without the trip hearing about it.
 */
@Injectable()
export class LiveService implements OnModuleInit, OnModuleDestroy {
  private timer: NodeJS.Timeout | null = null;
  /** `tripId:userId` -> when they last pinged. See ping(). */
  private readonly lastPing = new Map<string, number>();

  constructor(
    private readonly presence: PresenceRegistry,
    private readonly events: TripEventBus,
  ) {}

  onModuleInit(): void {
    this.timer = setInterval(() => this.sweep(), SWEEP_INTERVAL_MS);
    // Nothing here should keep the process (or a Jest worker) alive.
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    // Before Nest closes the HTTP server, which waits for every open response.
    this.presence.closeAll();
  }

  join(
    tripId: string,
    connectionId: string,
    userId: string,
    username: string,
    close: () => void,
  ): boolean {
    if (!this.presence.join(tripId, connectionId, userId, username, close))
      return false;
    this.broadcastPresence(tripId);
    return true;
  }

  /** "unknown" tells the caller to make the client reconnect its stream. */
  touch(
    tripId: string,
    connectionId: string,
    userId: string,
    view?: PresenceView,
  ): TouchResult {
    const result = this.presence.touch(tripId, connectionId, userId, view);
    if (result === "changed") this.broadcastPresence(tripId);
    return result;
  }

  leave(tripId: string, connectionId: string): void {
    if (this.presence.leave(tripId, connectionId)) {
      this.broadcastPresence(tripId);
    }
  }

  /**
   * Publishes a ping, or returns false if this member pinged a moment ago.
   *
   * The rate limit is per member per trip and lives in the same memory as
   * presence: it protects the people watching, not the database (there is no
   * row), so it does not need to survive a restart either.
   */
  ping(
    tripId: string,
    userId: string,
    username: string,
    coords: { lat: number; lng: number },
    now: number = Date.now(),
  ): boolean {
    const key = `${tripId}:${userId}`;
    const last = this.lastPing.get(key);
    if (last !== undefined && now - last < PING_MIN_INTERVAL_MS) return false;
    this.lastPing.set(key, now);

    this.events.emit(tripId, {
      type: "ping",
      actorUserId: userId,
      username,
      pingId: randomUUID(),
      lat: coords.lat,
      lng: coords.lng,
      ttlMs: PING_TTL_MS,
    });
    return true;
  }

  broadcastPresence(tripId: string): void {
    this.events.emit(tripId, {
      type: "presence",
      actorUserId: null,
      members: this.presence.snapshot(tripId),
    });
  }

  sweep(now: number = Date.now()): void {
    for (const tripId of this.presence.sweep(now)) {
      this.broadcastPresence(tripId);
    }
    // Otherwise the rate-limit map keeps one entry per member per trip forever;
    // an expired entry allows the next ping anyway, so dropping it is free.
    for (const [key, at] of this.lastPing) {
      if (now - at > PING_MIN_INTERVAL_MS) this.lastPing.delete(key);
    }
  }
}
