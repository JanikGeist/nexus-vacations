import { Injectable, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import {
  PresenceRegistry,
  type PresenceView,
  type TouchResult,
} from "./presence.registry";
import { TripEventBus } from "./trip-events";

/** How often stale connections are reaped. A third of the TTL. */
const SWEEP_INTERVAL_MS = 15_000;

/**
 * Owns the one piece of state PresenceRegistry deliberately does not: the
 * timer. Also the single place presence changes turn into bus events, so no
 * call site can mutate the roster without the trip hearing about it.
 */
@Injectable()
export class LiveService implements OnModuleInit, OnModuleDestroy {
  private timer: NodeJS.Timeout | null = null;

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
  }

  join(
    tripId: string,
    connectionId: string,
    userId: string,
    username: string,
    close: () => void,
  ): void {
    this.presence.join(tripId, connectionId, userId, username, close);
    this.broadcastPresence(tripId);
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
  }
}
