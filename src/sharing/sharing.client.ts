import { Injectable, Logger } from "@nestjs/common";
import type { Request } from "express";

const SHARING_URL = process.env["SHARING_URL"] ?? "http://nexus-sharing:3000";
const REQUEST_TIMEOUT_MS = Number.parseInt(
  process.env["SHARING_TIMEOUT_MS"] ?? "5000",
  10,
);

export interface SharePermissions {
  read: boolean;
  write: boolean;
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
 * creator. Every call relays the X-Auth-Request-* headers Traefik already
 * validated for the inbound request one hop further over the internal nexus-net —
 * the same trust model every internal service-to-service call in this stack uses
 * (see nexus-todos's NotificationsClient) — rather than spoofing an identity of
 * its own.
 */
@Injectable()
export class SharingClient {
  private readonly logger = new Logger(SharingClient.name);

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
        ...this.forwardedHeaders(req),
      },
      body: JSON.stringify({ resourceType: "trip", resourceId: tripId }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (res.status === 403) return null;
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
        headers: this.forwardedHeaders(req),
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

  private forwardedHeaders(req: Request): Record<string, string> {
    const pick = (name: string): string | undefined => {
      const v = req.headers[name];
      return typeof v === "string" ? v : undefined;
    };

    const headers: Record<string, string> = {};
    const user = pick("x-auth-request-user");
    const email = pick("x-auth-request-email");
    const username = pick("x-auth-request-preferred-username");
    if (user) headers["x-auth-request-user"] = user;
    if (email) headers["x-auth-request-email"] = email;
    if (username) headers["x-auth-request-preferred-username"] = username;
    return headers;
  }
}
