import { Injectable } from "@nestjs/common";
import { DelegationTokenService } from "@janikgeist/nexus-authz";

const REALTIME_URL =
  process.env["REALTIME_URL"] ?? "http://nexus-realtime:3000";
const REQUEST_TIMEOUT_MS = Number.parseInt(
  process.env["REALTIME_TIMEOUT_MS"] ?? "5000",
  10,
);

/** Only the parts of nexus-realtime's Room this service has any use for. */
export interface LinkedRoom {
  id: string;
  title: string | null;
}

/**
 * The trip's chat room in nexus-realtime.
 *
 * Deliberately three calls and no fourth. A linked room's roster IS the trip's
 * roster, read live from nexus-sharing on every request over there, so there is
 * nothing to add a member to and nothing to remove one from — granting someone
 * a share on the trip has already given them the chat, and revoking it has
 * already taken it away. The only membership fact nexus-realtime cannot read
 * for itself is that the trip stopped existing, which is what deleteRoom says.
 */
@Injectable()
export class RealtimeClient {
  constructor(private readonly tokens: DelegationTokenService) {}

  /**
   * Opens the trip's chat room, or re-asserts an existing one.
   *
   * Idempotent on (sourceType, sourceId), so calling it on create, on rename
   * and from the backfill is safe — the second call updates the title and owner
   * rather than making a second room.
   */
  async openRoom({
    createdBy,
    ...room
  }: {
    sourceType: string;
    sourceId: string;
    title: string;
    createdBy: string;
  }): Promise<LinkedRoom> {
    const res = await fetch(`${REALTIME_URL}/internal/rooms`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        // The room's creator of record is the token's `sub`, not a body field.
        ...this.tokens.authHeader("nexus-realtime", { userId: createdBy }),
      },
      body: JSON.stringify(room),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(
        `nexus-realtime responded ${res.status}: ${text.slice(0, 200)}`,
      );
    }

    return (await res.json()) as LinkedRoom;
  }

  /** Closes the room for a trip that no longer exists. Idempotent. */
  async deleteRoom(sourceType: string, sourceId: string): Promise<void> {
    const res = await fetch(`${REALTIME_URL}/internal/rooms`, {
      method: "DELETE",
      headers: {
        "content-type": "application/json",
        ...this.tokens.authHeader("nexus-realtime"),
      },
      body: JSON.stringify({ sourceType, sourceId }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(
        `nexus-realtime responded ${res.status}: ${text.slice(0, 200)}`,
      );
    }
  }
}
