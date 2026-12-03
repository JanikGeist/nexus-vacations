import { Injectable } from "@nestjs/common";
import type { SharePermissions } from "../sharing/sharing.client";

/** How long nexus-sharing's "is a member" answer is trusted. */
export const TRIP_ACCESS_CACHE_MS = 60_000;

/** Above this many entries, a write first drops the expired ones. */
const PRUNE_AT = 5_000;

interface Entry {
  permissions: SharePermissions;
  at: number;
}

/**
 * nexus-sharing's positive answers per (trip, user), kept for a minute so
 * opening a trip (a dozen requests and a live stream) asks it once.
 *
 * Only grants go in: letting someone in a minute late is a nuisance, letting
 * someone linger a minute after losing access is a leak. A revocation clears
 * the entry at once: the owner's revoke here, and nexus-sharing's
 * share-revoked event for every other path (a member leaving, a deleted user).
 */
@Injectable()
export class TripAccessCache {
  private readonly entries = new Map<string, Entry>();

  get(
    tripId: string,
    userId: string,
    now: number = Date.now(),
  ): SharePermissions | undefined {
    const k = key(tripId, userId);
    const hit = this.entries.get(k);
    if (!hit) return undefined;
    if (now - hit.at >= TRIP_ACCESS_CACHE_MS) {
      this.entries.delete(k);
      return undefined;
    }
    return hit.permissions;
  }

  set(
    tripId: string,
    userId: string,
    permissions: SharePermissions,
    now: number = Date.now(),
  ): void {
    if (this.entries.size >= PRUNE_AT) this.prune(now);
    this.entries.set(key(tripId, userId), { permissions, at: now });
  }

  /** Forget one member's answer, or everyone's on the trip. */
  invalidate(tripId: string, userId?: string): void {
    if (userId) {
      this.entries.delete(key(tripId, userId));
      return;
    }
    for (const k of this.entries.keys()) {
      if (k.startsWith(`${tripId} `)) this.entries.delete(k);
    }
  }

  prune(now: number = Date.now()): void {
    for (const [k, entry] of this.entries) {
      if (now - entry.at >= TRIP_ACCESS_CACHE_MS) this.entries.delete(k);
    }
  }

  get size(): number {
    return this.entries.size;
  }
}

function key(tripId: string, userId: string): string {
  return `${tripId} ${userId}`;
}
