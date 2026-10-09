import { Injectable, Logger } from "@nestjs/common";
import { EventEmitter } from "node:events";
import type { PresenceMember } from "./presence.registry";

/**
 * Everything that can change a trip under a viewer's feet.
 *
 * Payloads carry ids and the actor, never the changed rows: the client
 * re-fetches, which keeps the per-viewer shaping the read endpoints already do
 * — `myVote`, `voters` withheld under anonymousVoting, distances against the
 * viewer's own `?origin=` override — correct without serialising a different
 * body per subscriber.
 *
 * `actorUserId` is null for events no member triggered (a link unfurl
 * finishing, a presence sweep), and always null for votes: every member gets
 * every event, so a voter id would tell them who voted on what, which
 * anonymous voting promises they can't see (TKT-121). The read endpoints decide
 * per viewer whether `voters` are shown.
 */
export type TripEvent =
  | { type: "presence"; actorUserId: null; members: PresenceMember[] }
  /**
   * "Look at this spot" — a transient marker, not a proposal. Nothing is
   * stored: a ping that arrives after you close the tab never happened, which
   * is the whole point of it being a gesture rather than a record. It is the
   * one event that carries its own content, because there is no row for a
   * recipient to go and read.
   */
  | {
      type: "ping";
      actorUserId: string;
      username: string;
      pingId: string;
      lat: number;
      lng: number;
      /** How long clients should keep showing it. */
      ttlMs: number;
    }
  | { type: "proposal.created"; actorUserId: string; proposalId: string }
  | { type: "proposal.deleted"; actorUserId: string; proposalId: string }
  | { type: "vote.changed"; actorUserId: null; proposalId: string }
  | {
      type: "comment.added";
      actorUserId: string;
      proposalId: string;
      commentId: string;
    }
  | {
      type: "comment.deleted";
      actorUserId: string;
      proposalId: string;
      commentId: string;
    }
  | {
      type: "comment.link.resolved";
      actorUserId: null;
      proposalId: string;
      commentId: string;
      linkId: string;
    }
  | { type: "trip.renamed"; actorUserId: string }
  | { type: "trip.settings.changed"; actorUserId: string }
  | { type: "trip.locked"; actorUserId: string; proposalId: string }
  | { type: "trip.unlocked"; actorUserId: string }
  | { type: "runoff.started"; actorUserId: string }
  | { type: "runoff.cancelled"; actorUserId: string }
  /**
   * Deliberately carries no proposalId: every viewer receives it, and the
   * tally stays hidden from members until the lock.
   */
  | { type: "runoff.vote.changed"; actorUserId: null }
  | { type: "trip.deleted"; actorUserId: string }
  | { type: "access.changed"; actorUserId: string };

export type TripEventListener = (event: TripEvent) => void;

/**
 * In-process pub/sub, one channel per trip.
 *
 * Emitting is fire-and-forget by contract: every call site sits after the write
 * that produced the event, so a throwing subscriber must never turn a completed
 * mutation into a 500. `emit` therefore swallows and logs.
 */
@Injectable()
export class TripEventBus {
  private readonly logger = new Logger(TripEventBus.name);
  private readonly emitter = new EventEmitter();

  constructor() {
    // One listener per open tab per trip; the default cap of 10 is a leak
    // warning for a channel that is meant to have many.
    this.emitter.setMaxListeners(0);
  }

  emit(tripId: string, event: TripEvent): void {
    try {
      this.emitter.emit(channel(tripId), event);
    } catch (err: unknown) {
      this.logger.warn(
        `Failed to publish ${event.type} for trip ${tripId}: ${String(err)}`,
      );
    }
  }

  /** Returns the unsubscribe function — callers must invoke it on disconnect. */
  subscribe(tripId: string, listener: TripEventListener): () => void {
    const name = channel(tripId);
    this.emitter.on(name, listener);
    return () => {
      this.emitter.off(name, listener);
    };
  }

  subscriberCount(tripId: string): number {
    return this.emitter.listenerCount(channel(tripId));
  }
}

function channel(tripId: string): string {
  return `trip:${tripId}`;
}
