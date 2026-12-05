import { Injectable, Logger, OnModuleInit } from "@nestjs/common";
import {
  EVENTS_EXCHANGE,
  MessageConsumers,
  PoisonMessageError,
} from "@nexusofconstructs/messaging";
import type { Prisma } from "@prisma/client";
import { TripEventBus } from "../live/trip-events";

/** Published by nexus-user after an admin deleted a user. */
export const USER_DELETED = "user.user.deleted";

/** Stands in for a deleted user on proposals and comments kept for others. */
export const DELETED_USER_ID = "00000000-0000-0000-0000-000000000000";
export const DELETED_USER_NAME = "Deleted user";

export interface UserDeleted {
  /** The deleted user's Keycloak sub. */
  userId: string;
}

/**
 * Applies the TKT-15 decision for trips: trips the user owns go, for
 * everyone; in other people's trips their proposals and comments stay as
 * "Deleted user" and their votes are removed, so tallies only count people
 * who still exist. Trip memberships live in nexus-sharing, which cleans up
 * after the same event.
 */
@Injectable()
export class UserCleanupConsumer implements OnModuleInit {
  private readonly logger = new Logger(UserCleanupConsumer.name);

  constructor(
    private readonly consumers: MessageConsumers,
    private readonly live: TripEventBus,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.consumers.register<UserDeleted, Prisma.TransactionClient>({
      purpose: "user-cleanup",
      bindings: [{ exchange: EVENTS_EXCHANGE, routingKey: USER_DELETED }],
      validate: toUserDeleted,
      handle: async ({ data, tx, afterCommit }) => {
        const r = await this.removeUser(tx, data.userId);
        // Anyone with a deleted trip open is sent back to the list, once the
        // delete is committed and a re-fetch no longer finds the trip.
        afterCommit(() => {
          for (const tripId of r.deletedTripIds) {
            this.live.emit(tripId, {
              type: "trip.deleted",
              actorUserId: DELETED_USER_ID,
            });
          }
        });
        this.logger.log(
          `user ${data.userId} deleted: removed ${r.deletedTripIds.length} trip(s) and ${r.votes} vote(s), anonymised ${r.proposals} proposal(s) and ${r.comments} comment(s)`,
        );
      },
    });
  }

  /**
   * Runs in the message's transaction, so its writes and the
   * processed-message record commit together.
   */
  async removeUser(
    tx: Prisma.TransactionClient,
    userId: string,
  ): Promise<{
    deletedTripIds: string[];
    votes: number;
    proposals: number;
    comments: number;
  }> {
    const trips = await tx.trip.findMany({
      where: { createdBy: userId },
      select: { id: true },
    });
    const deletedTripIds = trips.map((t) => t.id);
    // Proposals, votes and comments in them cascade with the trip.
    await tx.trip.deleteMany({ where: { id: { in: deletedTripIds } } });

    const votes = await tx.vote.deleteMany({ where: { userId } });
    const runoffVotes = await tx.runoffVote.deleteMany({ where: { userId } });
    const proposals = await tx.proposal.updateMany({
      where: { createdBy: userId },
      data: { createdBy: DELETED_USER_ID },
    });
    const comments = await tx.comment.updateMany({
      where: { userId },
      data: { userId: DELETED_USER_ID, username: DELETED_USER_NAME },
    });
    return {
      deletedTripIds,
      votes: votes.count + runoffVotes.count,
      proposals: proposals.count,
      comments: comments.count,
    };
  }
}

export function toUserDeleted(data: unknown): UserDeleted {
  const userId = (data as { userId?: unknown } | null)?.userId;
  if (typeof userId !== "string" || userId === "") {
    throw new PoisonMessageError("user.user.deleted without a userId");
  }
  if (userId === DELETED_USER_ID) {
    throw new PoisonMessageError(
      "refusing to clean up the deleted-user stand-in",
    );
  }
  return { userId };
}
