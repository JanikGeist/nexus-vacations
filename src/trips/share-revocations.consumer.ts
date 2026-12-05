import { Injectable, Logger, OnModuleInit } from "@nestjs/common";
import {
  EVENTS_EXCHANGE,
  MessageConsumers,
  PoisonMessageError,
} from "@nexusofconstructs/messaging";
import { TripAccessCache } from "./trip-access.cache";

/** Published by nexus-sharing when a grantee loses access to a resource. */
export const SHARE_REVOKED = "sharing.share.revoked";

export interface ShareRevoked {
  resourceType: string;
  resourceId: string;
  /** The grantee who lost access. */
  userId: string;
}

/**
 * Makes a revoked trip share take effect at once despite the access cache.
 *
 * The owner's own revoke clears the cache directly; this covers every other
 * way a share ends (a deleted user, a revoke made through nexus-sharing
 * itself). Only memory changes, so the message's transaction just records it
 * as handled.
 */
@Injectable()
export class ShareRevocationsConsumer implements OnModuleInit {
  private readonly logger = new Logger(ShareRevocationsConsumer.name);

  constructor(
    private readonly consumers: MessageConsumers,
    private readonly access: TripAccessCache,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.consumers.register<ShareRevoked>({
      purpose: "share-revocations",
      bindings: [{ exchange: EVENTS_EXCHANGE, routingKey: SHARE_REVOKED }],
      validate: toShareRevoked,
      handle: ({ data }) => {
        this.handle(data);
        return Promise.resolve();
      },
    });
  }

  handle(data: ShareRevoked): void {
    if (data.resourceType !== "trip") return;
    this.access.invalidate(data.resourceId, data.userId);
    this.logger.log(
      `trip ${data.resourceId} revoked for ${data.userId}, cached access dropped`,
    );
  }
}

export function toShareRevoked(data: unknown): ShareRevoked {
  const d = (data ?? {}) as Record<string, unknown>;
  const fields = ["resourceType", "resourceId", "userId"] as const;
  const missing = fields.filter((f) => typeof d[f] !== "string" || d[f] === "");
  if (missing.length > 0) {
    throw new PoisonMessageError(`missing ${missing.join(", ")}`);
  }
  return {
    resourceType: d["resourceType"] as string,
    resourceId: d["resourceId"] as string,
    userId: d["userId"] as string,
  };
}
