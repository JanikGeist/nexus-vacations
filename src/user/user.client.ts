import { Injectable, Logger } from "@nestjs/common";
import { DelegationTokenService } from "@janikgeist/nexus-authz";

const USER_URL = process.env["USER_URL"] ?? "http://nexus-user";
const REQUEST_TIMEOUT_MS = Number.parseInt(
  process.env["USER_TIMEOUT_MS"] ?? "5000",
  10,
);

interface InternalUser {
  id: string;
  email: string;
  username: string;
}

/**
 * Resolves a Keycloak sub to a display name via nexus-user's internal,
 * DelegationGuard-protected lookup.
 *
 * Only needed for the trip's owner: everyone else on a trip is there because
 * of a nexus-sharing Share, which already carries the grantee's username.
 * The owner has no share — they are the creator — so their name has to come
 * from the service that owns user identity.
 */
@Injectable()
export class UserClient {
  private readonly logger = new Logger(UserClient.name);

  constructor(private readonly tokens: DelegationTokenService) {}

  /** Returns null rather than throwing: a missing name must not fail a roster. */
  async findUsername(sub: string): Promise<string | null> {
    try {
      const res = await fetch(`${USER_URL}/internal/users/${sub}`, {
        headers: { authorization: `Bearer ${this.tokens.sign("nexus-user")}` },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!res.ok) {
        this.logger.warn(`nexus-user responded ${res.status} for sub ${sub}`);
        return null;
      }
      return ((await res.json()) as InternalUser).username ?? null;
    } catch (err: unknown) {
      this.logger.warn(`Failed to resolve username for ${sub}: ${String(err)}`);
      return null;
    }
  }
}
