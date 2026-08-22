import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from "@nestjs/common";
import type { Request } from "express";
import type { Comment, Prisma, Trip } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import { SharingClient, type TripMember } from "../sharing/sharing.client";
import { UserClient } from "../user/user.client";
import { DestinationsService } from "../destinations/destinations.service";
import {
  isKnownCountryCode,
  countryByCode,
} from "../destinations/country-index";
import {
  NotificationsClient,
  type OutgoingNotification,
} from "../notifications/notifications.client";
import type { Identity } from "../authz/identity";
import type { CreateTripDto } from "./dto/create-trip.dto";
import type { UpdateTripDto } from "./dto/update-trip.dto";
import type { UpdateTripSettingsDto } from "./dto/update-trip-settings.dto";
import type { CreateProposalDto } from "./dto/create-proposal.dto";
import type { CastVoteDto } from "./dto/cast-vote.dto";
import type { LockTripDto } from "./dto/lock-trip.dto";
import type { CreateCommentDto } from "./dto/create-comment.dto";

export interface Access {
  owner: boolean;
  write: boolean;
}

/** Just enough of the winning proposal to name it on a trip card. */
export interface LockedProposalSummary {
  id: string;
  label: string | null;
  lat: number;
  lng: number;
}

export interface TripListItem extends Trip {
  /** Null unless the trip is locked; the destination that was chosen. */
  lockedProposal: LockedProposalSummary | null;
}

const proposalInclude = {
  votes: true,
  _count: { select: { comments: true } },
} satisfies Prisma.ProposalInclude;
type ProposalRow = Prisma.ProposalGetPayload<{
  include: typeof proposalInclude;
}>;

@Injectable()
export class TripsService {
  private readonly logger = new Logger(TripsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly sharing: SharingClient,
    private readonly destinations: DestinationsService,
    private readonly notifications: NotificationsClient,
    private readonly users: UserClient,
  ) {}

  async create(ownerUserId: string, dto: CreateTripDto): Promise<Trip> {
    return this.prisma.trip.create({
      data: { name: dto.name, createdBy: ownerUserId },
    });
  }

  /** Owned trips union trips nexus-sharing has granted this user access to. */
  async list(userId: string, req: Request): Promise<TripListItem[]> {
    const grantedIds = await this.sharing.listGrantedTripIds(req);
    const trips = await this.prisma.trip.findMany({
      where: { OR: [{ createdBy: userId }, { id: { in: grantedIds } }] },
      orderBy: { createdAt: "desc" },
    });

    // A decided trip should say what was decided, not just that it was. The
    // winning proposal is resolved here rather than by the client, which would
    // otherwise need one detail request per locked trip to render the list.
    // One extra query covers them all.
    const lockedIds = trips
      .map((t) => t.lockedProposalId)
      .filter((id): id is string => id !== null);

    const winners = lockedIds.length
      ? await this.prisma.proposal.findMany({
          where: { id: { in: lockedIds } },
          select: { id: true, label: true, lat: true, lng: true },
        })
      : [];
    const byId = new Map(winners.map((p) => [p.id, p]));

    return trips.map((trip) => ({
      ...trip,
      lockedProposal: trip.lockedProposalId
        ? (byId.get(trip.lockedProposalId) ?? null)
        : null,
    }));
  }

  /**
   * `originOverride` is a per-request, per-viewer substitute for the trip's
   * stored departure country ("view departures from my country too" —
   * nothing is written back). Undefined means no override was requested;
   * a country code that isn't in the bundled dataset is rejected outright
   * rather than silently falling through to the stored value, since that
   * would hide a typo as "override had no effect".
   */
  async get(
    identity: Identity,
    req: Request,
    tripId: string,
    originOverride?: string,
  ) {
    if (originOverride !== undefined && !isKnownCountryCode(originOverride)) {
      throw new BadRequestException(`Unknown country code: ${originOverride}`);
    }

    const trip = await this.getTripOr404(tripId);
    const access = await this.authorize(identity, req, trip);
    if (!access) throw new ForbiddenException("Not a member of this trip");

    const proposals = await this.prisma.proposal.findMany({
      where: { tripId },
      include: proposalInclude,
      orderBy: { createdAt: "asc" },
    });

    const effectiveOriginCode = originOverride ?? trip.originCountry ?? null;

    return {
      ...trip,
      originCountry: trip.originCountry
        ? countryByCode(trip.originCountry)
        : null,
      effectiveOriginCountry: effectiveOriginCode
        ? countryByCode(effectiveOriginCode)
        : null,
      originOverridden: originOverride !== undefined,
      myAccess: access,
      proposals: proposals.map((p) =>
        this.mapProposal(p, trip, identity.userId, effectiveOriginCode),
      ),
    };
  }

  async rename(
    ownerUserId: string,
    tripId: string,
    dto: UpdateTripDto,
  ): Promise<Trip> {
    const trip = await this.getOwnedTrip(ownerUserId, tripId);
    return this.prisma.trip.update({
      where: { id: trip.id },
      data: { name: dto.name },
    });
  }

  /**
   * Owner only. Proposals/votes/comments cascade via the schema, but the trip's
   * Share rows live in nexus-sharing and would be left dangling — a removed
   * member's GET /shares/granted would still return this trip forever. So the
   * shares are revoked first (best-effort: a nexus-sharing hiccup must not
   * block deleting your own trip), then members are told the trip is gone.
   */
  async delete(
    ownerUserId: string,
    req: Request,
    tripId: string,
  ): Promise<void> {
    const trip = await this.getOwnedTrip(ownerUserId, tripId);

    let members: TripMember[] = [];
    try {
      // Service-level: must also catch shares this owner did not create.
      members = await this.sharing.listMembersAsService(trip.id);
      for (const member of members) {
        // Only share-backed members can be revoked; an owner entry carries no
        // shareId because ownership is not a grant.
        if (member.shareId) await this.sharing.revokeShare(req, member.shareId);
      }
    } catch (err: unknown) {
      this.logger.warn(
        `Failed to revoke shares while deleting trip ${trip.id}: ${String(err)}`,
      );
    }

    await this.prisma.trip.delete({ where: { id: trip.id } });

    for (const member of members) {
      this.notifyUser(member.userId, {
        channels: ["browser", "ntfy"],
        title: "Trip deleted",
        body: `"${trip.name}" was deleted by its owner.`,
        contextKey: "vacations-trip-deleted",
        data: { tripId: trip.id },
      });
    }
  }

  async updateSettings(
    ownerUserId: string,
    tripId: string,
    dto: UpdateTripSettingsDto,
  ): Promise<Trip> {
    const trip = await this.getOwnedTrip(ownerUserId, tripId);
    return this.prisma.trip.update({
      where: { id: trip.id },
      data: {
        ...(dto.maxProposalsPerUser !== undefined
          ? { maxProposalsPerUser: dto.maxProposalsPerUser }
          : {}),
        ...(dto.anonymousVoting !== undefined
          ? { anonymousVoting: dto.anonymousVoting }
          : {}),
        // dto.originCountry validated against the bundled country dataset by
        // @IsIn(KNOWN_COUNTRY_CODES) on the DTO — nothing further to check here.
        ...(dto.originCountry !== undefined
          ? { originCountry: dto.originCountry }
          : {}),
      },
    });
  }

  async lock(
    ownerUserId: string,
    tripId: string,
    dto: LockTripDto,
  ): Promise<Trip> {
    const trip = await this.getOwnedTrip(ownerUserId, tripId);
    const proposal = await this.prisma.proposal.findUnique({
      where: { id: dto.proposalId },
    });
    if (!proposal || proposal.tripId !== trip.id) {
      throw new BadRequestException("Proposal does not belong to this trip");
    }

    const updated = await this.prisma.trip.update({
      where: { id: trip.id },
      data: { status: "LOCKED", lockedProposalId: proposal.id },
    });

    this.notifyAllMembers(updated, ownerUserId, {
      channels: ["browser", "ntfy"],
      title: `${trip.name}: decision locked in`,
      body: `${proposal.label ?? `${proposal.lat}, ${proposal.lng}`} was chosen as the destination.`,
      contextKey: "vacations-trip-locked",
      data: { tripId: trip.id, proposalId: proposal.id },
    });

    return updated;
  }

  async unlock(ownerUserId: string, tripId: string): Promise<Trip> {
    const trip = await this.getOwnedTrip(ownerUserId, tripId);
    const updated = await this.prisma.trip.update({
      where: { id: trip.id },
      data: { status: "PLANNING", lockedProposalId: null },
    });

    this.notifyAllMembers(updated, ownerUserId, {
      channels: ["browser", "ntfy"],
      title: `${trip.name} reopened`,
      body: "The trip was reopened for more proposals and votes.",
      contextKey: "vacations-trip-unlocked",
      data: { tripId: trip.id },
    });

    return updated;
  }

  async createProposal(
    identity: Identity,
    req: Request,
    tripId: string,
    dto: CreateProposalDto,
  ) {
    const trip = await this.getTripOr404(tripId);
    const access = await this.authorize(identity, req, trip);
    if (!access?.write)
      throw new ForbiddenException("No write access to this trip");
    this.assertNotLocked(trip);

    if (trip.maxProposalsPerUser !== null) {
      const count = await this.prisma.proposal.count({
        where: { tripId: trip.id, createdBy: identity.userId },
      });
      if (count >= trip.maxProposalsPerUser) {
        throw new ForbiddenException(
          `You've reached the limit of ${trip.maxProposalsPerUser} proposal(s) for this trip`,
        );
      }
    }

    const proposal = await this.prisma.proposal.create({
      data: {
        tripId: trip.id,
        createdBy: identity.userId,
        label: dto.label ?? null,
        lat: dto.lat,
        lng: dto.lng,
      },
      include: proposalInclude,
    });

    this.notifyAllMembers(trip, identity.userId, {
      channels: ["browser", "ntfy"],
      title: `New proposal for ${trip.name}`,
      body: `${identity.username || identity.userId} proposed ${
        dto.label ?? `${dto.lat}, ${dto.lng}`
      }`,
      contextKey: "vacations-proposal-created",
      data: { tripId: trip.id, proposalId: proposal.id },
    });

    return this.mapProposal(
      proposal,
      trip,
      identity.userId,
      trip.originCountry,
    );
  }

  async deleteProposal(
    identity: Identity,
    req: Request,
    tripId: string,
    proposalId: string,
  ): Promise<void> {
    const trip = await this.getTripOr404(tripId);
    const access = await this.authorize(identity, req, trip);
    if (!access) throw new ForbiddenException("Not a member of this trip");
    this.assertNotLocked(trip);

    const proposal = await this.getProposalOr404(tripId, proposalId);
    if (proposal.createdBy !== identity.userId && !access.owner) {
      throw new ForbiddenException(
        "Only the author or the trip owner can delete a proposal",
      );
    }

    await this.prisma.proposal.delete({ where: { id: proposalId } });
  }

  async castVote(
    identity: Identity,
    req: Request,
    tripId: string,
    proposalId: string,
    dto: CastVoteDto,
  ): Promise<void> {
    const trip = await this.getTripOr404(tripId);
    const access = await this.authorize(identity, req, trip);
    if (!access?.write)
      throw new ForbiddenException("No write access to this trip");
    this.assertNotLocked(trip);
    await this.getProposalOr404(tripId, proposalId);

    const value = dto.value.toUpperCase();
    const username = identity.username || identity.userId;
    await this.prisma.vote.upsert({
      where: { proposalId_userId: { proposalId, userId: identity.userId } },
      create: { proposalId, userId: identity.userId, username, value },
      update: { value, username },
    });
  }

  async removeVote(
    identity: Identity,
    req: Request,
    tripId: string,
    proposalId: string,
  ): Promise<void> {
    const trip = await this.getTripOr404(tripId);
    const access = await this.authorize(identity, req, trip);
    if (!access?.write)
      throw new ForbiddenException("No write access to this trip");
    this.assertNotLocked(trip);
    await this.getProposalOr404(tripId, proposalId);

    await this.prisma.vote.deleteMany({
      where: { proposalId, userId: identity.userId },
    });
  }

  /**
   * Comments are discussion, not decision-making — unlike proposals/votes,
   * adding one is allowed even after the trip is locked, and (unlike votes)
   * authorship is always visible: anonymousVoting only governs vote responses.
   * Any member (read-only share included) may comment.
   */
  async addComment(
    identity: Identity,
    req: Request,
    tripId: string,
    proposalId: string,
    dto: CreateCommentDto,
  ): Promise<Comment> {
    const trip = await this.getTripOr404(tripId);
    const access = await this.authorize(identity, req, trip);
    if (!access) throw new ForbiddenException("Not a member of this trip");
    const proposal = await this.getProposalOr404(tripId, proposalId);

    const comment = await this.prisma.comment.create({
      data: {
        proposalId,
        userId: identity.userId,
        username: identity.username || identity.userId,
        body: dto.body,
      },
    });

    // Narrower than proposals/locks: only the proposal's author is notified,
    // not the whole trip — a comment thread paging every member would be noisy.
    if (proposal.createdBy !== identity.userId) {
      this.notifyUser(proposal.createdBy, {
        channels: ["browser", "ntfy"],
        title: `New comment on your proposal in ${trip.name}`,
        body: `${identity.username || identity.userId}: ${dto.body.slice(0, 200)}`,
        contextKey: "vacations-comment-added",
        data: { tripId: trip.id, proposalId, commentId: comment.id },
      });
    }

    return comment;
  }

  async listComments(
    identity: Identity,
    req: Request,
    tripId: string,
    proposalId: string,
  ): Promise<Comment[]> {
    const trip = await this.getTripOr404(tripId);
    const access = await this.authorize(identity, req, trip);
    if (!access) throw new ForbiddenException("Not a member of this trip");
    await this.getProposalOr404(tripId, proposalId);

    return this.prisma.comment.findMany({
      where: { proposalId },
      orderBy: { createdAt: "asc" },
    });
  }

  async deleteComment(
    identity: Identity,
    req: Request,
    tripId: string,
    proposalId: string,
    commentId: string,
  ): Promise<void> {
    const trip = await this.getTripOr404(tripId);
    const access = await this.authorize(identity, req, trip);
    if (!access) throw new ForbiddenException("Not a member of this trip");

    const comment = await this.prisma.comment.findUnique({
      where: { id: commentId },
    });
    if (!comment || comment.proposalId !== proposalId) {
      throw new NotFoundException("Comment not found");
    }
    if (comment.userId !== identity.userId && !access.owner) {
      throw new ForbiddenException(
        "Only the author or the trip owner can delete a comment",
      );
    }

    await this.prisma.comment.delete({ where: { id: commentId } });
  }

  /** Any member (owner or active share) can see the trip's access roster. */
  async listAccess(
    identity: Identity,
    req: Request,
    tripId: string,
  ): Promise<TripMember[]> {
    const trip = await this.getTripOr404(tripId);
    const access = await this.authorize(identity, req, trip);
    if (!access) throw new ForbiddenException("Not a member of this trip");

    // A real user is asking, so let nexus-sharing authorise it from their own
    // session rather than spending a service token on it.
    const shared = await this.sharing.listMembersAsUser(req, trip.id);

    // The owner holds no Share — they are the creator — so nexus-sharing never
    // lists them. A "who has access" roster that omits the one person who
    // always has it is simply wrong, so they are added here. Their name has to
    // come from nexus-user: there is no share row carrying it.
    const ownerUsername =
      trip.createdBy === identity.userId && identity.username
        ? identity.username
        : await this.users.findUsername(trip.createdBy);

    const owner: TripMember = {
      shareId: null, // nothing to revoke — ownership is not a grant
      userId: trip.createdBy,
      username: ownerUsername ?? "Unknown user",
      write: true,
      owner: true,
    };

    // Guard against a trip that was also shared back to its own owner, which
    // would otherwise list them twice.
    return [owner, ...shared.filter((m) => m.userId !== trip.createdBy)];
  }

  /**
   * Owner only. Confirms the share actually belongs to this trip (beyond
   * nexus-sharing's own ownership check) before revoking, then notifies the
   * removed member.
   */
  async revokeAccess(
    ownerUserId: string,
    req: Request,
    tripId: string,
    shareId: string,
  ): Promise<void> {
    const trip = await this.getOwnedTrip(ownerUserId, tripId);
    const share = await this.sharing.getShare(req, shareId);
    if (
      !share ||
      share.resourceType !== "trip" ||
      share.resourceId !== trip.id
    ) {
      throw new NotFoundException("Access grant not found for this trip");
    }

    await this.sharing.revokeShare(req, shareId);

    this.notifyUser(share.granteeUserId, {
      channels: ["browser", "ntfy"],
      title: "Access removed",
      body: `Your access to "${trip.name}" was removed.`,
      contextKey: "vacations-access-revoked",
      data: { tripId: trip.id },
    });
  }

  private assertNotLocked(trip: Trip): void {
    if (trip.status === "LOCKED") {
      throw new ConflictException(
        "Trip is locked — a decision has already been made",
      );
    }
  }

  /** Owner has full access; anyone else needs an active nexus-sharing Share. */
  private async authorize(
    identity: Identity,
    req: Request,
    trip: Trip,
  ): Promise<Access | null> {
    if (trip.createdBy === identity.userId) return { owner: true, write: true };
    const permissions = await this.sharing.checkAccess(req, trip.id);
    if (!permissions) return null;
    return { owner: false, write: permissions.write };
  }

  private async getTripOr404(tripId: string): Promise<Trip> {
    const trip = await this.prisma.trip.findUnique({ where: { id: tripId } });
    if (!trip) throw new NotFoundException("Trip not found");
    return trip;
  }

  private async getOwnedTrip(
    ownerUserId: string,
    tripId: string,
  ): Promise<Trip> {
    const trip = await this.getTripOr404(tripId);
    if (trip.createdBy !== ownerUserId) {
      throw new ForbiddenException("Only the trip owner can do this");
    }
    return trip;
  }

  /**
   * Fire-and-forget push to every trip member (owner + everyone nexus-sharing
   * lists for this trip) except excludeUserId — used for events the whole
   * group cares about (new proposal, lock/unlock). Never blocks or throws:
   * a slow/down nexus-notifications or nexus-sharing must never delay or fail
   * the action that triggered it.
   */
  private notifyAllMembers(
    trip: Trip,
    excludeUserId: string,
    notification: Omit<OutgoingNotification, "recipientUserId">,
  ): void {
    this.sharing
      .listMembersAsService(trip.id)
      .then((members) => {
        const recipients = new Set<string>([
          trip.createdBy,
          ...members.map((m) => m.userId),
        ]);
        recipients.delete(excludeUserId);
        for (const userId of recipients) {
          this.notifyUser(userId, notification);
        }
      })
      .catch((err: unknown) => {
        this.logger.warn(
          `Failed to list members for trip ${trip.id} notification fan-out: ${String(err)}`,
        );
      });
  }

  /** Fire-and-forget push to a single user — used for narrower, one-recipient events. */
  private notifyUser(
    userId: string,
    notification: Omit<OutgoingNotification, "recipientUserId">,
  ): void {
    void this.notifications
      .send({ recipientUserId: userId, ...notification })
      .catch((err: unknown) => {
        this.logger.warn(`Failed to notify ${userId}: ${String(err)}`);
      });
  }

  private async getProposalOr404(tripId: string, proposalId: string) {
    const proposal = await this.prisma.proposal.findUnique({
      where: { id: proposalId },
    });
    if (!proposal || proposal.tripId !== tripId) {
      throw new NotFoundException("Proposal not found");
    }
    return proposal;
  }

  /**
   * Always includes vote counts, the requester's own vote, comment count, and
   * the destination's distance/airport/search-link info (see
   * DestinationsService.describe — fully synchronous, no I/O, so this stays
   * safe to call once per proposal on every trip load). The per-voter
   * breakdown (userId/username per vote) is only included when the trip has
   * anonymous voting turned off.
   */
  private mapProposal(
    proposal: ProposalRow,
    trip: Trip,
    requestingUserId: string,
    effectiveOriginCode: string | null,
  ) {
    const upvotes = proposal.votes.filter((v) => v.value === "UP").length;
    const downvotes = proposal.votes.filter((v) => v.value === "DOWN").length;
    const myVote =
      proposal.votes.find((v) => v.userId === requestingUserId)?.value ?? null;
    const destination = this.destinations.describe(
      effectiveOriginCode,
      proposal.lat,
      proposal.lng,
    );

    const { votes, _count, ...rest } = proposal;
    return {
      ...rest,
      upvotes,
      downvotes,
      myVote,
      commentCount: _count.comments,
      destination,
      ...(trip.anonymousVoting
        ? {}
        : {
            voters: votes.map((v) => ({
              userId: v.userId,
              username: v.username,
              value: v.value,
            })),
          }),
    };
  }
}
