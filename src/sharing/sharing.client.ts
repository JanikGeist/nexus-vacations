import { Injectable, Logger, UnauthorizedException } from "@nestjs/common";
import type { Request } from "express";
import {
  ACCESS_TOKEN_HEADER,
  ServiceTokenClient,
} from "@nexusofconstructs/authz";

const SHARING_URL = process.env["SHARING_URL"] ?? "http://nexus-sharing:3000";
const REQUEST_TIMEOUT_MS = Number.parseInt(
  process.env["SHARING_TIMEOUT_MS"] ?? "5000",
  10,
);

export interface SharePermissions {
  read: boolean;
  write: boolean;
}

export interface TripMember {
  /** Null for the trip's owner, who holds no share and so cannot be revoked. */
  shareId: string | null;
  userId: string;
  username: string;
  write: boolean;
  owner: boolean;
}

export interface ShareSummary {
  id: string;
  resourceType: string;
  resourceId: string;
  granteeUserId: string;
  granteeUsername: string;
}

/**
 * The minimal projection both membership endpoints return — nexus-sharing
 * deliberately withholds notification prefs, expiry and the share message.
 */
interface RawShareMember {
  id: string;
  granteeUserId: string;
  granteeUsername: string;
  permWrite: boolean;
}

function toMembers(shares: RawShareMember[]): TripMember[] {
  return shares.map((s) => ({
    shareId: s.id,
    userId: s.granteeUserId,
    username: s.granteeUsername,
    write: s.permWrite,
    owner: false,
  }));
}

interface GrantedShare {
  resourceId: string;
}

interface GrantedSharesPage {
  items: GrantedShare[];
  nextCursor: string | null;
}

/**
 * Client for nexus-sharing, the sole source of trip membership beyond the trip's
 * creator. User-scoped calls (checkAccess, listGrantedTripIds, listMembersAsUser,
 * getShare, revokeShare) act as the requesting user: their access token,
 * exchanged by Keycloak for one addressed to nexus-sharing (RFC 8693), so
 * nexus-sharing verifies the same user itself rather than trusting an identity
 * this service could make up (TKT-125). listMembersAsService and the owner
 * registration use this service's own token instead: they must work whichever
 * member triggered the call (e.g. notification fan-out from a non-owner's
 * action), and the owner comes from the trip record.
 */
@Injectable()
export class SharingClient {
  private readonly logger = new Logger(SharingClient.name);

  constructor(private readonly tokens: ServiceTokenClient) {}

  /**
   * Whether the requesting user (from the relayed headers) holds an active Share
   * for this trip. Returns null when nexus-sharing has none (403).
   */
  async checkAccess(
    req: Request,
    tripId: string,
  ): Promise<SharePermissions | null> {
    const res = await fetch(`${SHARING_URL}/shares/access-token`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(await this.asUser(req)),
      },
      body: JSON.stringify({ resourceType: "trip", resourceId: tripId }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    // No share: nexus-sharing answers 404 since TKT-116 (403 before). Either
    // way the caller isn't a member, which the trip service turns into its own
    // answer; only anything else is a fault.
    if (res.status === 403 || res.status === 404) return null;
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(
        `nexus-sharing responded ${res.status}: ${text.slice(0, 200)}`,
      );
    }

    const body = (await res.json()) as { permissions: SharePermissions };
    return body.permissions;
  }

  /** Ids of trips shared with the requesting user (as opposed to owned by them). */
  async listGrantedTripIds(req: Request): Promise<string[]> {
    const ids: string[] = [];
    let cursor: string | null = null;

    do {
      const url = new URL(`${SHARING_URL}/shares/granted`);
      url.searchParams.set("resourceType", "trip");
      url.searchParams.set("limit", "200");
      if (cursor) url.searchParams.set("cursor", cursor);

      const res = await fetch(url, {
        headers: await this.asUser(req),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!res.ok) {
        const text = await res.text().catch(() => "");
        throw new Error(
          `nexus-sharing responded ${res.status}: ${text.slice(0, 200)}`,
        );
      }

      const body = (await res.json()) as GrantedSharesPage;
      ids.push(...body.items.map((s) => s.resourceId));
      cursor = body.nextCursor;
    } while (cursor);

    return ids;
  }

  /**
   * The trip's members, authorised by the requesting user's own session.
   * nexus-sharing enforces that the caller is themselves on the trip, so no
   * service token is involved — preferred wherever a real user drives the
   * request.
   */
  async listMembersAsUser(req: Request, tripId: string): Promise<TripMember[]> {
    const url = new URL(`${SHARING_URL}/shares/members`);
    url.searchParams.set("resourceType", "trip");
    url.searchParams.set("resourceId", tripId);

    const res = await fetch(url, {
      headers: await this.asUser(req),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(
        `nexus-sharing responded ${res.status}: ${text.slice(0, 200)}`,
      );
    }

    return toMembers((await res.json()) as RawShareMember[]);
  }

  /**
   * The trip's members with no user in the request at all, via nexus-sharing's
   * ServiceTokenGuard-protected internal route.
   *
   * Reserved for the two cases that genuinely have no usable caller identity:
   * notification fan-out (any member can trigger it, but it must reach
   * everyone) and revoking a trip's shares on delete (which must also catch
   * shares the deleting owner did not create). Anything a real user drives
   * should use listMembersAsUser instead.
   */
  async listMembersAsService(tripId: string): Promise<TripMember[]> {
    const url = new URL(`${SHARING_URL}/internal/shares`);
    url.searchParams.set("resourceType", "trip");
    url.searchParams.set("resourceId", tripId);

    const res = await fetch(url, {
      headers: { ...(await this.tokens.authHeader("nexus-sharing")) },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(
        `nexus-sharing responded ${res.status}: ${text.slice(0, 200)}`,
      );
    }

    return toMembers((await res.json()) as RawShareMember[]);
  }

  /**
   * Fetches one share as its owner (relayed headers) — used to confirm a
   * share actually belongs to the trip it's being revoked through before
   * calling revokeShare. Returns null on 403/404 (not owned, or gone).
   */
  async getShare(req: Request, shareId: string): Promise<ShareSummary | null> {
    const res = await fetch(`${SHARING_URL}/shares/${shareId}`, {
      headers: await this.asUser(req),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (res.status === 403 || res.status === 404) return null;
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(
        `nexus-sharing responded ${res.status}: ${text.slice(0, 200)}`,
      );
    }

    return (await res.json()) as ShareSummary;
  }

  /** Revokes a share as its owner (relayed headers). */
  async revokeShare(req: Request, shareId: string): Promise<void> {
    const res = await fetch(`${SHARING_URL}/shares/${shareId}`, {
      method: "DELETE",
      headers: await this.asUser(req),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok && res.status !== 204) {
      const text = await res.text().catch(() => "");
      throw new Error(
        `nexus-sharing responded ${res.status}: ${text.slice(0, 200)}`,
      );
    }
  }

  /**
   * Ends every share on a trip being deleted, in one call, with this service's
   * own token: nexus-sharing lets the service that owns the trip type do this,
   * whoever created the shares.
   */
  async revokeAllForTrip(tripId: string): Promise<void> {
    const res = await fetch(`${SHARING_URL}/internal/resources/shares`, {
      method: "DELETE",
      headers: {
        "content-type": "application/json",
        ...(await this.tokens.authHeader("nexus-sharing")),
      },
      body: JSON.stringify({ resourceType: "trip", resourceId: tripId }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(
        `nexus-sharing responded ${res.status}: ${text.slice(0, 200)}`,
      );
    }
  }

  /**
   * Declares this service the owner of a trip it created.
   *
   * nexus-sharing refuses to create a share for a resource whose owner it was
   * never told about — it cannot check an ownership claim made by a browser and
   * deliberately calls nobody to ask — so without this, a trip's owner cannot
   * invite anyone to it. It is also what makes the owner a member of their own
   * trip: an owner holds no share, so before the registry existed nexus-sharing
   * reported the creator of an uninvited-to trip as not belonging to it.
   *
   * Best-effort at every call site. An unregistered trip is a trip nobody can
   * be invited to until the backfill re-runs; a trip create that fails because
   * nexus-sharing hiccuped is a trip lost.
   */
  async setResourceOwner(tripId: string, ownerUserId: string): Promise<void> {
    // This service's own statement about its trip, with its own token: the
    // owner comes from the trip record, never from whoever triggered the call.
    await this.ownerRequest("PUT", {
      resourceType: "trip",
      resourceId: tripId,
      ownerUserId,
    });
  }

  async clearResourceOwner(tripId: string): Promise<void> {
    await this.ownerRequest("DELETE", {
      resourceType: "trip",
      resourceId: tripId,
    });
  }

  private async ownerRequest(
    method: "PUT" | "DELETE",
    body: Record<string, string>,
  ): Promise<void> {
    const res = await fetch(`${SHARING_URL}/internal/resources/owner`, {
      method,
      headers: {
        "content-type": "application/json",
        ...(await this.tokens.authHeader("nexus-sharing")),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(
        `nexus-sharing responded ${res.status}: ${text.slice(0, 200)}`,
      );
    }
  }

  /**
   * A token for nexus-sharing that acts as the requesting user: theirs,
   * exchanged by Keycloak (RFC 8693), so nexus-sharing sees the same user
   * without this service being able to name any other (TKT-125).
   */
  private async asUser(req: Request): Promise<{ authorization: string }> {
    const token = req.headers[ACCESS_TOKEN_HEADER];
    if (typeof token !== "string") {
      throw new UnauthorizedException("Missing access token");
    }
    return this.tokens.authHeaderFor("nexus-sharing", token);
  }
}
