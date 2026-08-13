import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import type { Request } from "express";
import type { Comment, Prisma, Trip } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import { SharingClient } from "../sharing/sharing.client";
import { FlightTimeEstimator } from "../flight-time/flight-time-estimator";
import type { Identity } from "../authz/identity";
import type { CreateTripDto } from "./dto/create-trip.dto";
import type { UpdateTripSettingsDto } from "./dto/update-trip-settings.dto";
import type { CreateProposalDto } from "./dto/create-proposal.dto";
import type { CastVoteDto } from "./dto/cast-vote.dto";
import type { LockTripDto } from "./dto/lock-trip.dto";
import type { CreateCommentDto } from "./dto/create-comment.dto";

export interface Access {
  owner: boolean;
  write: boolean;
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
  constructor(
    private readonly prisma: PrismaService,
    private readonly sharing: SharingClient,
    private readonly flightTime: FlightTimeEstimator,
  ) {}

  async create(ownerUserId: string, dto: CreateTripDto): Promise<Trip> {
    return this.prisma.trip.create({
      data: { name: dto.name, createdBy: ownerUserId },
    });
  }

  /** Owned trips union trips nexus-sharing has granted this user access to. */
  async list(userId: string, req: Request): Promise<Trip[]> {
    const grantedIds = await this.sharing.listGrantedTripIds(req);
    return this.prisma.trip.findMany({
      where: { OR: [{ createdBy: userId }, { id: { in: grantedIds } }] },
      orderBy: { createdAt: "desc" },
    });
  }

  async get(identity: Identity, req: Request, tripId: string) {
    const trip = await this.getTripOr404(tripId);
    const access = await this.authorize(identity, req, trip);
    if (!access) throw new ForbiddenException("Not a member of this trip");

    const proposals = await this.prisma.proposal.findMany({
      where: { tripId },
      include: proposalInclude,
      orderBy: { createdAt: "asc" },
    });

    return {
      ...trip,
      myAccess: access,
      proposals: await Promise.all(
        proposals.map((p) => this.mapProposal(p, trip, identity.userId)),
      ),
    };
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

    return this.prisma.trip.update({
      where: { id: trip.id },
      data: { status: "LOCKED", lockedProposalId: proposal.id },
    });
  }

  async unlock(ownerUserId: string, tripId: string): Promise<Trip> {
    const trip = await this.getOwnedTrip(ownerUserId, tripId);
    return this.prisma.trip.update({
      where: { id: trip.id },
      data: { status: "PLANNING", lockedProposalId: null },
    });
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
    return this.mapProposal(proposal, trip, identity.userId);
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
    await this.getProposalOr404(tripId, proposalId);

    return this.prisma.comment.create({
      data: {
        proposalId,
        userId: identity.userId,
        username: identity.username || identity.userId,
        body: dto.body,
      },
    });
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
   * an estimated flight time from Germany. The per-voter breakdown
   * (userId/username per vote) is only included when the trip has anonymous
   * voting turned off.
   */
  private async mapProposal(
    proposal: ProposalRow,
    trip: Trip,
    requestingUserId: string,
  ) {
    const upvotes = proposal.votes.filter((v) => v.value === "UP").length;
    const downvotes = proposal.votes.filter((v) => v.value === "DOWN").length;
    const myVote =
      proposal.votes.find((v) => v.userId === requestingUserId)?.value ?? null;
    const flightTimeFromGermany = await this.flightTime.estimate(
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
      flightTimeFromGermany,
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
