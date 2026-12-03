import { Injectable } from "@nestjs/common";

/**
 * What a member currently has open. `composing` is `comments` plus an active
 * draft — it is a distinct kind rather than a flag so the client can render
 * "is typing…" without a second channel.
 */
export type TouchResult = "unknown" | "unchanged" | "changed";

export type PresenceView =
  | { kind: "trip" }
  | { kind: "proposal"; id: string }
  | { kind: "comments"; id: string }
  | { kind: "composing"; id: string };

/** One member as the rest of the trip sees them. */
export interface PresenceMember {
  userId: string;
  username: string;
  /** Deduplicated across that member's open tabs, most recently active first. */
  views: PresenceView[];
  /** Epoch ms of their earliest still-live connection. */
  since: number;
}

interface Connection {
  userId: string;
  username: string;
  view: PresenceView;
  joinedAt: number;
  lastSeen: number;
  /** Ends the SSE response, so an evicted client reconnects and re-joins. */
  close: () => void;
}

/**
 * How long a connection survives without a heartbeat. Deliberately longer than
 * twice the client's heartbeat interval so one dropped beat is not an eviction.
 */
export const PRESENCE_TTL_MS = 45_000;

/**
 * Who is in which trip, right now, in this process's memory.
 *
 * Presence is worthless the moment the process holding the sockets dies, so
 * there is nothing here worth persisting — the clients simply reconnect and
 * re-announce. This does mean presence is per-replica: nexus-vacations runs a
 * single container (see docker-compose.yml), and scaling it out would need the
 * fan-out moved onto a shared bus before this class could be trusted.
 *
 * Keyed by connection rather than by user because one member with the trip
 * open in two tabs is genuinely looking at two things, and closing one tab must
 * not take their presence away.
 *
 * Pure: no timers and no I/O of its own — LiveService drives `sweep`.
 */
@Injectable()
export class PresenceRegistry {
  private readonly trips = new Map<string, Map<string, Connection>>();
  private closing = false;

  join(
    tripId: string,
    connectionId: string,
    userId: string,
    username: string,
    close: () => void,
    now: number = Date.now(),
  ): boolean {
    // A request that was still checking membership when closeAll() ran would
    // register a stream nobody ends, and the HTTP server would wait for it
    // until SIGKILL. The caller ends it instead.
    if (this.closing) return false;
    let connections = this.trips.get(tripId);
    if (!connections) {
      connections = new Map();
      this.trips.set(tripId, connections);
    }
    connections.set(connectionId, {
      userId,
      username,
      view: { kind: "trip" },
      joinedAt: now,
      lastSeen: now,
      close,
    });
    return true;
  }

  /**
   * Marks a connection alive, optionally moving it to a new view.
   *
   * - `unknown` — never seen, already swept, or claimed by a different user;
   *   the caller's cue to make the client reconnect rather than silently
   *   dropping it off the roster.
   * - `unchanged` — a plain heartbeat. Nothing for the trip to redraw, which
   *   is why this is distinguished at all: broadcasting every beat would have
   *   each client re-rendering the roster on every other client's timer.
   * - `changed` — the view moved; the trip needs the new snapshot.
   */
  touch(
    tripId: string,
    connectionId: string,
    userId: string,
    view?: PresenceView,
    now: number = Date.now(),
  ): TouchResult {
    const connection = this.trips.get(tripId)?.get(connectionId);
    if (!connection || connection.userId !== userId) return "unknown";
    connection.lastSeen = now;
    if (!view || sameView(connection.view, view)) return "unchanged";
    connection.view = view;
    return "changed";
  }

  /**
   * Ends every open stream. Runs on shutdown: an open SSE response would keep
   * the HTTP server from closing until Docker's SIGKILL, and the clients just
   * reconnect to the next instance. Collected first, because `close` calls back
   * into `leave`.
   */
  closeAll(): void {
    this.closing = true;
    const all = [...this.trips.values()].flatMap((c) => [...c.values()]);
    for (const connection of all) connection.close();
  }

  /** Idempotent: eviction and the socket's own close handler both call this. */
  leave(tripId: string, connectionId: string): boolean {
    const connections = this.trips.get(tripId);
    if (!connections?.delete(connectionId)) return false;
    if (connections.size === 0) this.trips.delete(tripId);
    return true;
  }

  /**
   * The trip's roster, one entry per member however many tabs they have open.
   * Views are ordered by that tab's last heartbeat so the freshest one reads
   * first, which is the one a "what are they looking at" label should show.
   */
  snapshot(tripId: string): PresenceMember[] {
    const connections = this.trips.get(tripId);
    if (!connections) return [];

    const byUser = new Map<string, PresenceMember>();
    for (const connection of [...connections.values()].sort(
      (a, b) => b.lastSeen - a.lastSeen,
    )) {
      const existing = byUser.get(connection.userId);
      if (!existing) {
        byUser.set(connection.userId, {
          userId: connection.userId,
          username: connection.username,
          views: [connection.view],
          since: connection.joinedAt,
        });
        continue;
      }
      existing.since = Math.min(existing.since, connection.joinedAt);
      if (!existing.views.some((v) => sameView(v, connection.view))) {
        existing.views.push(connection.view);
      }
    }

    return [...byUser.values()];
  }

  /**
   * Drops connections that stopped heartbeating and closes their responses.
   * Returns the trips whose roster changed, for the caller to re-broadcast.
   *
   * Closing is done after the map is mutated: `close` runs the response's own
   * close handler, which calls back into `leave`.
   */
  sweep(now: number = Date.now()): string[] {
    const changed: string[] = [];
    const evicted: Connection[] = [];

    for (const [tripId, connections] of this.trips) {
      let removed = false;
      for (const [connectionId, connection] of connections) {
        if (now - connection.lastSeen <= PRESENCE_TTL_MS) continue;
        connections.delete(connectionId);
        evicted.push(connection);
        removed = true;
      }
      if (removed) changed.push(tripId);
      if (connections.size === 0) this.trips.delete(tripId);
    }

    for (const connection of evicted) connection.close();
    return changed;
  }

  /** Test/diagnostic helper — total live connections across all trips. */
  connectionCount(): number {
    let total = 0;
    for (const connections of this.trips.values()) total += connections.size;
    return total;
  }
}

function sameView(a: PresenceView, b: PresenceView): boolean {
  if (a.kind !== b.kind) return false;
  return "id" in a && "id" in b ? a.id === b.id : true;
}
