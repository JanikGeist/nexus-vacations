import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from "@nestjs/common";
import { type Identity } from "@nexusofconstructs/authz";
import type { Request } from "express";
import type { Prisma, RunoffVote, Trip } from "@prisma/client";
import {
  type Page,
  type PageQueryDto,
  pageArgs,
  toPage,
} from "../common/page.dto";
import { PrismaService } from "../prisma/prisma.service";
import { RealtimeClient } from "../realtime/realtime.client";
import { TripAccessCache } from "./trip-access.cache";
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
import type { CreateTripDto } from "./dto/create-trip.dto";
import type { UpdateTripDto } from "./dto/update-trip.dto";
import type { UpdateTripSettingsDto } from "./dto/update-trip-settings.dto";
import type { CreateProposalDto } from "./dto/create-proposal.dto";
import type { CastVoteDto } from "./dto/cast-vote.dto";
import type { LockTripDto } from "./dto/lock-trip.dto";
import type { StartRunoffDto } from "./dto/start-runoff.dto";
import type { CastRunoffVoteDto } from "./dto/cast-runoff-vote.dto";
import type { CreateCommentDto } from "./dto/create-comment.dto";
import { FilesClient, type FileStream } from "../files/files.client";
import {
  LinkPreviewService,
  type PreviewImage,
} from "../link-preview/link-preview.service";
import { extractFirstUrl } from "../link-preview/extract-urls";
import { TripEventBus } from "../live/trip-events";

/** A trip after provisionTrip, and whether its owner of record landed. */
export interface ProvisionedTrip {
  trip: Trip;
  ownerRegistered: boolean;
}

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

/**
 * A runoff as one viewer sees it. The tally is the owner's to watch while the
 * vote is open — members only learn it once the trip is locked, so nobody
 * bandwagons onto the leader in the very situation a runoff exists to settle.
 */
export interface RunoffView {
  finalistIds: string[];
  votesCast: number;
  /** The finalist the viewer picked, or null if they haven't voted. */
  myVote: string | null;
  /** Votes per finalist id; null while hidden from this viewer. */
  tallies: Record<string, number> | null;
  /** Who has voted, not for what. Omitted under anonymousVoting. */
  voters?: { userId: string; username: string }[];
  /** Who voted for what, once locked. Omitted under anonymousVoting. */
  results?: { userId: string; username: string; proposalId: string }[];
}

export interface TripListItem extends Trip {
  /** Null unless the trip is locked; the destination that was chosen. */
  lockedProposal: LockedProposalSummary | null;
}

const commentInclude = {
  attachments: { orderBy: { position: "asc" } },
  links: { orderBy: { createdAt: "asc" } },
} satisfies Prisma.CommentInclude;
type CommentRow = Prisma.CommentGetPayload<{ include: typeof commentInclude }>;

/**
 * An attachment as the browser sees it. The nexus-files id is deliberately not
 * part of this shape: the file belongs to whoever posted it and only they can
 * fetch it from nexus-files directly, so the id would be useless to everyone
 * else and misleading to hand out. `url` points back at this service, which is
 * where trip membership is checked.
 */
export interface CommentAttachmentView {
  id: string;
  filename: string;
  contentType: string;
  url: string;
}

/**
 * An unfurled link as the browser sees it.
 *
 * The origin's own image URL is deliberately not part of this shape, for the
 * same reason the nexus-files id is left out of an attachment: `imageUrl`
 * points back at this service instead. That keeps hotlink protection and
 * expiring CDN signatures out of the browser's way — and means reading a trip
 * thread never makes a member's browser talk to Instagram, which would hand
 * their IP to Meta just for scrolling.
 */
export interface CommentLinkView {
  id: string;
  /** Where the card goes when clicked — the URL as posted. */
  url: string;
  status: string;
  siteName: string | null;
  title: string | null;
  description: string | null;
  /** Null when the unfurl found no image; otherwise a route on this service. */
  imageUrl: string | null;
}

export interface CommentView {
  id: string;
  proposalId: string;
  userId: string;
  username: string;
  body: string;
  createdAt: Date;
  attachments: CommentAttachmentView[];
  links: CommentLinkView[];
}

/** An attachment's bytes plus the name to serve them under. */
export type AttachmentContent = FileStream & { filename: string };

/** What a photo-only comment says in a push notification. */
function photoSummary(count: number): string {
  return count === 1 ? "📷 Photo" : `📷 ${count} photos`;
}

const proposalInclude = {
  votes: true,
  _count: { select: { comments: true } },
} satisfies Prisma.ProposalInclude;
type ProposalRow = Prisma.ProposalGetPayload<{
  include: typeof proposalInclude;
}>;

/** A comment as the AI sees it: no user id, no attachment or link ids. */
export interface CommentSummary {
  id: string;
  username: string;
  text: string;
  createdAt: Date;
  /** Attached images; their bytes are not offered to the AI. */
  photos: number;
}

/** A thread is long text: a smaller default page than the platform's 50. */
const COMMENT_SUMMARY_PAGE_SIZE = 20;

export interface TripMemberSummaryList {
  items: {
    username: string;
    role: "owner" | "editor" | "viewer";
    canEdit: boolean;
  }[];
  nextCursor: null;
}

@Injectable()
export class TripsService {
  private readonly logger = new Logger(TripsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly sharing: SharingClient,
    private readonly destinations: DestinationsService,
    private readonly notifications: NotificationsClient,
    private readonly users: UserClient,
    private readonly files: FilesClient,
    private readonly linkPreviews: LinkPreviewService,
    private readonly live: TripEventBus,
    private readonly realtime: RealtimeClient,
    private readonly accessCache: TripAccessCache,
  ) {}

  async create(ownerUserId: string, dto: CreateTripDto): Promise<Trip> {
    const trip = await this.prisma.trip.create({
      data: { name: dto.name, createdBy: ownerUserId },
    });

    return (await this.provisionTrip(trip)).trip;
  }

  /**
   * The two things a new trip needs from other services: an owner of record in
   * nexus-sharing, and a chat room in nexus-realtime.
   *
   * Also the repair path — re-running it is what POST /:tripId/chat and the
   * backfill script do, so both are safe to call on a trip that is already
   * fully provisioned.
   *
   * Ownership first: it is what makes the owner a member of their own trip, so
   * if only one of the two lands, the chat that opens is one they can actually
   * enter.
   *
   * Both are best-effort and separately guarded. A trip that exists without its
   * chat is degraded and repairable; a trip create that 500s because another
   * service hiccuped is simply lost. Awaited rather than fired and forgotten
   * because the caller needs chatRoomId in the response, and both clients carry
   * their own timeout.
   */
  private async provisionTrip(trip: Trip): Promise<ProvisionedTrip> {
    let ownerRegistered = true;
    try {
      await this.sharing.setResourceOwner(trip.id, trip.createdBy);
    } catch (err: unknown) {
      ownerRegistered = false;
      this.logger.warn(
        `Failed to register ownership of trip ${trip.id}: ${String(err)}`,
      );
    }

    try {
      const room = await this.realtime.openRoom({
        sourceType: "trip",
        sourceId: trip.id,
        title: trip.name,
        createdBy: trip.createdBy,
      });
      if (room.id === trip.chatRoomId) return { trip, ownerRegistered };

      const updated = await this.prisma.trip.update({
        where: { id: trip.id },
        data: { chatRoomId: room.id },
      });
      return { trip: updated, ownerRegistered };
    } catch (err: unknown) {
      this.logger.warn(
        `Failed to open chat room for trip ${trip.id}: ${String(err)}`,
      );
      return { trip, ownerRegistered };
    }
  }

  /**
   * Ensures the trip has a chat room, for any member who opens the drawer.
   *
   * The healing path for a trip created while nexus-realtime was down, or one
   * the backfill missed. Any member may call it: it is idempotent, and it
   * always registers trip.createdBy as the owner rather than the caller.
   */
  async ensureChatRoom(
    identity: Identity,
    req: Request,
    tripId: string,
  ): Promise<{ chatRoomId: string | null }> {
    const trip = await this.getTripOr404(tripId);
    const access = await this.authorize(identity.userId, req, trip);
    if (!access) throw new NotFoundException("Trip not found");

    const { trip: updated } = await this.provisionTrip(trip);
    return { chatRoomId: updated.chatRoomId };
  }

  /**
   * Same, with no identity check — for the backfill script only. Reports both
   * steps, since either one failing leaves the trip in need of a re-run.
   */
  async provisionTripAsService(trip: Trip): Promise<ProvisionedTrip> {
    return this.provisionTrip(trip);
  }

  /** Owned trips union trips nexus-sharing has granted this user access to. */
  async list(
    userId: string,
    req: Request,
    query: PageQueryDto,
  ): Promise<Page<TripListItem>> {
    const grantedIds = await this.sharing.listGrantedTripIds(req);
    const rows = await this.prisma.trip.findMany({
      where: { OR: [{ createdBy: userId }, { id: { in: grantedIds } }] },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      ...pageArgs(query),
    });
    const { items: trips, nextCursor } = toPage(rows, query, (t) => t);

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

    return {
      items: trips.map((trip) => ({
        ...trip,
        lockedProposal: trip.lockedProposalId
          ? (byId.get(trip.lockedProposalId) ?? null)
          : null,
      })),
      nextCursor,
    };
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
    const access = await this.authorize(identity.userId, req, trip);
    if (!access) throw new NotFoundException("Trip not found");

    const proposals = await this.prisma.proposal.findMany({
      where: { tripId },
      include: proposalInclude,
      orderBy: { createdAt: "asc" },
    });

    const effectiveOriginCode = originOverride ?? trip.originCountry ?? null;

    // Only a trip that has had a runoff pays for the extra query.
    const finalistIds = proposals.filter((p) => p.isFinalist).map((p) => p.id);
    const runoff = finalistIds.length
      ? this.mapRunoff(
          trip,
          finalistIds,
          await this.prisma.runoffVote.findMany({ where: { tripId } }),
          access,
          identity.userId,
        )
      : null;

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
      runoff,
      proposals: proposals.map((p) =>
        this.mapProposal(p, trip, identity.userId, effectiveOriginCode),
      ),
    };
  }

  async rename(
    ownerUserId: string,
    req: Request,
    tripId: string,
    dto: UpdateTripDto,
  ): Promise<Trip> {
    const trip = await this.getOwnedTrip(ownerUserId, req, tripId);
    const updated = await this.prisma.trip.update({
      where: { id: trip.id },
      data: { name: dto.name },
    });
    this.live.emit(trip.id, { type: "trip.renamed", actorUserId: ownerUserId });

    // The chat room's title follows the trip's. Fire-and-forget: nothing in the
    // response depends on it and a stale chat title is cosmetic. openRoom is a
    // re-assertion, so it publishes room.renamed and open panels update live.
    void this.realtime
      .openRoom({
        sourceType: "trip",
        sourceId: trip.id,
        title: updated.name,
        createdBy: trip.createdBy,
      })
      .catch((err: unknown) => {
        this.logger.warn(
          `Failed to rename chat room for trip ${trip.id}: ${String(err)}`,
        );
      });

    return updated;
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
    const trip = await this.getOwnedTrip(ownerUserId, req, tripId);

    // Who to tell afterwards; separate from the revoke, so a failed listing
    // still ends every share.
    let members: TripMember[] = [];
    try {
      members = await this.sharing.listMembersAsService(trip.id);
    } catch (err: unknown) {
      this.logger.warn(
        `Failed to list members while deleting trip ${trip.id}: ${String(err)}`,
      );
    }

    try {
      // One call for every share, including ones this owner did not create.
      await this.sharing.revokeAllForTrip(trip.id);
    } catch (err: unknown) {
      this.logger.warn(
        `Failed to revoke shares while deleting trip ${trip.id}: ${String(err)}`,
      );
    }
    this.accessCache.invalidate(trip.id);

    await this.prisma.trip.delete({ where: { id: trip.id } });

    // Only once the trip is really gone (a trip that survived a failed delete
    // keeps its chat and its owner of record). Separate tries: one failing must
    // not skip the other.
    //
    // A linked room resolves its roster from the trip on every request, so the
    // one membership change nexus-realtime cannot work out for itself is that
    // the trip stopped existing.
    try {
      await this.realtime.deleteRoom("trip", trip.id);
    } catch (err: unknown) {
      this.logger.warn(
        `Failed to close chat room for trip ${trip.id}: ${String(err)}`,
      );
    }

    try {
      await this.sharing.clearResourceOwner(trip.id);
    } catch (err: unknown) {
      this.logger.warn(
        `Failed to clear ownership of trip ${trip.id}: ${String(err)}`,
      );
    }

    // Anyone with the trip open is now looking at something that no longer
    // exists; the frame is what sends them back to the list.
    this.live.emit(trip.id, { type: "trip.deleted", actorUserId: ownerUserId });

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
    req: Request,
    tripId: string,
    dto: UpdateTripSettingsDto,
  ): Promise<Trip> {
    const trip = await this.getOwnedTrip(ownerUserId, req, tripId);
    const updated = await this.prisma.trip.update({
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

    this.live.emit(trip.id, {
      type: "trip.settings.changed",
      actorUserId: ownerUserId,
    });
    return updated;
  }

  async lock(
    ownerUserId: string,
    req: Request,
    tripId: string,
    dto: LockTripDto,
  ): Promise<Trip> {
    const trip = await this.getOwnedTrip(ownerUserId, req, tripId);
    const proposal = await this.prisma.proposal.findUnique({
      where: { id: dto.proposalId },
    });
    if (!proposal || proposal.tripId !== trip.id) {
      throw new BadRequestException("Proposal does not belong to this trip");
    }
    // A runoff narrowed the field; locking outside it would make the vote
    // pointless. The owner can still cancel the runoff first.
    if (trip.status === "RUNOFF" && !proposal.isFinalist) {
      throw new BadRequestException("Only a runoff finalist can be locked in");
    }

    // Finalists and runoff votes are left in place so the result stays
    // visible on the decided trip; unlock is what clears them.
    const updated = await this.prisma.trip.update({
      where: { id: trip.id },
      data: { status: "LOCKED", lockedProposalId: proposal.id },
    });

    this.live.emit(trip.id, {
      type: "trip.locked",
      actorUserId: ownerUserId,
      proposalId: proposal.id,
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

  async unlock(
    ownerUserId: string,
    req: Request,
    tripId: string,
  ): Promise<Trip> {
    const trip = await this.getOwnedTrip(ownerUserId, req, tripId);
    // A reopened trip starts clean: any runoff that led to the lock is over.
    const [, , updated] = await this.prisma.$transaction([
      this.prisma.runoffVote.deleteMany({ where: { tripId: trip.id } }),
      this.prisma.proposal.updateMany({
        where: { tripId: trip.id, isFinalist: true },
        data: { isFinalist: false },
      }),
      this.prisma.trip.update({
        where: { id: trip.id },
        data: { status: "PLANNING", lockedProposalId: null },
      }),
    ]);

    this.live.emit(trip.id, {
      type: "trip.unlocked",
      actorUserId: ownerUserId,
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

  /**
   * Breaks a stalemate. The owner names the finalists; proposals and up/down
   * votes freeze, and every member gets one vote among the finalists until
   * the owner locks one of them in (or cancels, back to planning).
   */
  async startRunoff(
    ownerUserId: string,
    req: Request,
    tripId: string,
    dto: StartRunoffDto,
  ): Promise<Trip> {
    const trip = await this.getOwnedTrip(ownerUserId, req, tripId);
    this.assertPlanning(trip);

    const found = await this.prisma.proposal.count({
      where: { tripId: trip.id, id: { in: dto.proposalIds } },
    });
    if (found !== dto.proposalIds.length) {
      throw new BadRequestException(
        "Every finalist must be a proposal of this trip",
      );
    }

    // Clearing first means leftovers from an earlier runoff can never leak
    // into this one, whatever path ended it.
    const [, , , updated] = await this.prisma.$transaction([
      this.prisma.runoffVote.deleteMany({ where: { tripId: trip.id } }),
      this.prisma.proposal.updateMany({
        where: { tripId: trip.id, isFinalist: true },
        data: { isFinalist: false },
      }),
      this.prisma.proposal.updateMany({
        where: { tripId: trip.id, id: { in: dto.proposalIds } },
        data: { isFinalist: true },
      }),
      this.prisma.trip.update({
        where: { id: trip.id },
        data: { status: "RUNOFF" },
      }),
    ]);

    this.live.emit(trip.id, {
      type: "runoff.started",
      actorUserId: ownerUserId,
    });

    this.notifyAllMembers(updated, ownerUserId, {
      channels: ["browser", "ntfy"],
      title: `${trip.name}: runoff!`,
      body: `It's down to ${dto.proposalIds.length} finalists — you get one vote.`,
      contextKey: "vacations-runoff-started",
      data: { tripId: trip.id },
    });

    return updated;
  }

  async cancelRunoff(
    ownerUserId: string,
    req: Request,
    tripId: string,
  ): Promise<void> {
    const trip = await this.getOwnedTrip(ownerUserId, req, tripId);
    this.assertInRunoff(trip);

    await this.prisma.$transaction([
      this.prisma.runoffVote.deleteMany({ where: { tripId: trip.id } }),
      this.prisma.proposal.updateMany({
        where: { tripId: trip.id, isFinalist: true },
        data: { isFinalist: false },
      }),
      this.prisma.trip.update({
        where: { id: trip.id },
        data: { status: "PLANNING" },
      }),
    ]);

    this.live.emit(trip.id, {
      type: "runoff.cancelled",
      actorUserId: ownerUserId,
    });
  }

  /** One vote per member; casting again moves it to another finalist. */
  async castRunoffVote(
    identity: Identity,
    req: Request,
    tripId: string,
    dto: CastRunoffVoteDto,
  ): Promise<void> {
    const trip = await this.getTripOr404(tripId);
    const access = await this.authorize(identity.userId, req, trip);
    if (!access) throw new NotFoundException("Trip not found");
    if (!access.write)
      throw new ForbiddenException("No write access to this trip");
    this.assertInRunoff(trip);

    const proposal = await this.prisma.proposal.findUnique({
      where: { id: dto.proposalId },
    });
    if (!proposal || proposal.tripId !== trip.id || !proposal.isFinalist) {
      throw new BadRequestException("That proposal is not a runoff finalist");
    }

    const username = identity.username || identity.userId;
    await this.prisma.runoffVote.upsert({
      where: { tripId_userId: { tripId: trip.id, userId: identity.userId } },
      create: {
        tripId: trip.id,
        proposalId: proposal.id,
        userId: identity.userId,
        username,
      },
      update: { proposalId: proposal.id, username },
    });

    this.live.emit(trip.id, {
      type: "runoff.vote.changed",
      actorUserId: null,
    });
  }

  async removeRunoffVote(
    identity: Identity,
    req: Request,
    tripId: string,
  ): Promise<void> {
    const trip = await this.getTripOr404(tripId);
    const access = await this.authorize(identity.userId, req, trip);
    if (!access) throw new NotFoundException("Trip not found");
    if (!access.write)
      throw new ForbiddenException("No write access to this trip");
    this.assertInRunoff(trip);

    await this.prisma.runoffVote.deleteMany({
      where: { tripId: trip.id, userId: identity.userId },
    });

    this.live.emit(trip.id, {
      type: "runoff.vote.changed",
      actorUserId: null,
    });
  }

  async createProposal(
    identity: Identity,
    req: Request,
    tripId: string,
    dto: CreateProposalDto,
  ) {
    const trip = await this.getTripOr404(tripId);
    const access = await this.authorize(identity.userId, req, trip);
    if (!access) throw new NotFoundException("Trip not found");
    if (!access.write)
      throw new ForbiddenException("No write access to this trip");
    this.assertPlanning(trip);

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

    this.live.emit(trip.id, {
      type: "proposal.created",
      actorUserId: identity.userId,
      proposalId: proposal.id,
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
    const access = await this.authorize(identity.userId, req, trip);
    if (!access) throw new NotFoundException("Trip not found");
    this.assertPlanning(trip);

    const proposal = await this.getProposalOr404(tripId, proposalId);
    if (proposal.createdBy !== identity.userId && !access.owner) {
      throw new ForbiddenException(
        "Only the author or the trip owner can delete a proposal",
      );
    }

    await this.prisma.proposal.delete({ where: { id: proposalId } });

    this.live.emit(trip.id, {
      type: "proposal.deleted",
      actorUserId: identity.userId,
      proposalId,
    });
  }

  async castVote(
    identity: Identity,
    req: Request,
    tripId: string,
    proposalId: string,
    dto: CastVoteDto,
  ): Promise<void> {
    const trip = await this.getTripOr404(tripId);
    const access = await this.authorize(identity.userId, req, trip);
    if (!access) throw new NotFoundException("Trip not found");
    if (!access.write)
      throw new ForbiddenException("No write access to this trip");
    this.assertPlanning(trip);
    await this.getProposalOr404(tripId, proposalId);

    const value = dto.value.toUpperCase();
    const username = identity.username || identity.userId;
    await this.prisma.vote.upsert({
      where: { proposalId_userId: { proposalId, userId: identity.userId } },
      create: { proposalId, userId: identity.userId, username, value },
      update: { value, username },
    });

    this.live.emit(trip.id, {
      type: "vote.changed",
      actorUserId: null,
      proposalId,
    });
  }

  async removeVote(
    identity: Identity,
    req: Request,
    tripId: string,
    proposalId: string,
  ): Promise<void> {
    const trip = await this.getTripOr404(tripId);
    const access = await this.authorize(identity.userId, req, trip);
    if (!access) throw new NotFoundException("Trip not found");
    if (!access.write)
      throw new ForbiddenException("No write access to this trip");
    this.assertPlanning(trip);
    await this.getProposalOr404(tripId, proposalId);

    await this.prisma.vote.deleteMany({
      where: { proposalId, userId: identity.userId },
    });

    this.live.emit(trip.id, {
      type: "vote.changed",
      actorUserId: null,
      proposalId,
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
  ): Promise<CommentView> {
    const trip = await this.getTripOr404(tripId);
    const access = await this.authorize(identity.userId, req, trip);
    if (!access) throw new NotFoundException("Trip not found");
    const proposal = await this.getProposalOr404(tripId, proposalId);

    const body = dto.body?.trim() ?? "";
    // The same image picked twice is one attachment, not two.
    const fileIds = [...new Set(dto.photoFileIds ?? [])];
    if (!body && fileIds.length === 0) {
      throw new BadRequestException(
        "A comment needs text or at least one photo",
      );
    }

    const attachments = await this.describeAttachments(
      identity.userId,
      fileIds,
    );

    // One card per comment, as a messenger does: a comment pasting five links
    // would otherwise bury the thread under five cards.
    const linkUrl = extractFirstUrl(body);

    const comment = await this.prisma.$transaction(async (tx) => {
      const created = await tx.comment.create({
        data: {
          proposalId,
          userId: identity.userId,
          username: identity.username || identity.userId,
          body,
          attachments: { create: attachments },
          links: { create: linkUrl ? [{ url: linkUrl }] : [] },
        },
        include: commentInclude,
      });
      // Narrower than proposals/locks: only the proposal's author is
      // notified, not the whole trip, since a comment thread paging every
      // member would be noisy. Stored with the comment: both, or neither.
      if (proposal.createdBy !== identity.userId) {
        await this.notifications.send(
          {
            recipientUserId: proposal.createdBy,
            channels: ["browser", "ntfy"],
            title: `New comment on your proposal in ${trip.name}`,
            body: `${identity.username || identity.userId}: ${body ? body.slice(0, 200) : photoSummary(attachments.length)}`,
            contextKey: "vacations-comment-added",
            data: { tripId: trip.id, proposalId, commentId: created.id },
          },
          tx,
        );
      }
      return created;
    });

    // Fire-and-forget: the comment is already stored, and a slow or
    // unreachable site must not hold up the response. The row starts PENDING and the thread re-reads it once the
    // unfurl lands.
    const link = comment.links[0];
    if (link) {
      this.unfurlInBackground(link.id, link.url, () => {
        this.live.emit(trip.id, {
          type: "comment.link.resolved",
          actorUserId: null,
          proposalId,
          commentId: comment.id,
          linkId: link.id,
        });
      });
    }

    this.live.emit(trip.id, {
      type: "comment.added",
      actorUserId: identity.userId,
      proposalId,
      commentId: comment.id,
    });

    return this.toCommentView(tripId, comment);
  }

  /**
   * Turns client-supplied file ids into rows safe to store.
   *
   * The ids arrive from the browser, which uploaded the images to nexus-files
   * itself, so the ownership check is the whole security story here: without
   * it any member could attach an id they guessed and this service would
   * happily stream someone else's private file to the entire trip.
   */
  private async describeAttachments(
    userId: string,
    fileIds: string[],
  ): Promise<
    {
      fileId: string;
      filename: string;
      contentType: string;
      position: number;
    }[]
  > {
    const described = await Promise.all(
      fileIds.map((fileId) => this.files.describe(fileId)),
    );

    const rows = [];
    for (const [position, file] of described.entries()) {
      if (!file) {
        throw new BadRequestException("Attached file does not exist");
      }
      if (file.ownerUserId !== userId) {
        throw new ForbiddenException("You can only attach files you uploaded");
      }
      if (!file.contentType.startsWith("image/")) {
        throw new BadRequestException(
          "Only images can be attached to a comment",
        );
      }
      rows.push({
        fileId: fileIds[position] as string,
        filename: file.filename.slice(0, 255),
        contentType: file.contentType.slice(0, 100),
        position,
      });
    }
    return rows;
  }

  async listComments(
    identity: Identity,
    req: Request,
    tripId: string,
    proposalId: string,
  ): Promise<CommentView[]> {
    const trip = await this.getTripOr404(tripId);
    const access = await this.authorize(identity.userId, req, trip);
    if (!access) throw new NotFoundException("Trip not found");
    await this.getProposalOr404(tripId, proposalId);

    const comments = await this.prisma.comment.findMany({
      where: { proposalId },
      orderBy: { createdAt: "asc" },
      include: commentInclude,
    });

    return comments.map((comment) => this.toCommentView(tripId, comment));
  }

  async listCommentsSummary(
    identity: Identity,
    req: Request,
    tripId: string,
    proposalId: string,
    query: PageQueryDto,
  ): Promise<Page<CommentSummary>> {
    const trip = await this.getTripOr404(tripId);
    const access = await this.authorize(identity.userId, req, trip);
    if (!access) throw new NotFoundException("Trip not found");
    await this.getProposalOr404(tripId, proposalId);

    const paging = {
      ...query,
      limit: query.limit ?? COMMENT_SUMMARY_PAGE_SIZE,
    };
    const rows = await this.prisma.comment.findMany({
      where: { proposalId },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      include: { _count: { select: { attachments: true } } },
      ...pageArgs(paging),
    });
    return toPage(rows, paging, (c) => ({
      id: c.id,
      username: c.username,
      text: c.body,
      createdAt: c.createdAt,
      photos: c._count.attachments,
    }));
  }

  /**
   * Streams one attachment's bytes to a trip member.
   *
   * nexus-files scopes a file to its owner, so every member other than the
   * one who posted the image is refused there — this route exists to answer
   * the question nexus-files cannot: whether the caller is in the trip the
   * image was posted to. It is also where a revoked share stops working, which
   * is why the response is only cached briefly.
   */
  async streamAttachment(
    identity: Identity,
    req: Request,
    tripId: string,
    proposalId: string,
    commentId: string,
    attachmentId: string,
  ): Promise<AttachmentContent> {
    const trip = await this.getTripOr404(tripId);
    const access = await this.authorize(identity.userId, req, trip);
    if (!access) throw new NotFoundException("Trip not found");
    await this.getProposalOr404(tripId, proposalId);

    const attachment = await this.prisma.commentAttachment.findUnique({
      where: { id: attachmentId },
      include: { comment: { select: { proposalId: true } } },
    });
    // Every id in the path has to line up. Checking only the attachment id
    // would let a member of one trip read an attachment from another by
    // pasting it into their own trip's URL.
    if (
      !attachment ||
      attachment.commentId !== commentId ||
      attachment.comment.proposalId !== proposalId
    ) {
      throw new NotFoundException("Attachment not found");
    }

    const content = await this.files.stream(attachment.fileId);
    // The uploader can delete the image from their own drive at any time; the
    // thread it was posted in has to survive that, so the caller gets a 404 to
    // render a placeholder for rather than an error that breaks the thread.
    if (!content) {
      throw new NotFoundException("Attachment is no longer available");
    }

    return { ...content, filename: attachment.filename };
  }

  /**
   * Proxies one link preview's image to a trip member.
   *
   * The id checks mirror streamAttachment's for the same reason: without them
   * a member of one trip could read another trip's preview by pasting its link
   * id into their own trip's URL. Beyond that, proxying rather than handing
   * out the origin URL is what keeps hotlink protection, expiring CDN
   * signatures and the member's IP address out of the browser's problem space.
   */
  async streamLinkImage(
    identity: Identity,
    req: Request,
    tripId: string,
    proposalId: string,
    commentId: string,
    linkId: string,
  ): Promise<PreviewImage> {
    const trip = await this.getTripOr404(tripId);
    const access = await this.authorize(identity.userId, req, trip);
    if (!access) throw new NotFoundException("Trip not found");
    await this.getProposalOr404(tripId, proposalId);

    const link = await this.prisma.commentLink.findUnique({
      where: { id: linkId },
      include: { comment: { select: { proposalId: true } } },
    });
    if (
      !link ||
      link.commentId !== commentId ||
      link.comment.proposalId !== proposalId
    ) {
      throw new NotFoundException("Link preview not found");
    }

    const image = await this.linkPreviews.fetchImage(linkId);
    // The source post can be deleted, go private, or simply stop serving the
    // image. That is a normal outcome for a card posted weeks ago, so the
    // caller gets a 404 to render around rather than an error.
    if (!image) {
      throw new NotFoundException("Preview image is no longer available");
    }

    return image;
  }

  private toCommentView(tripId: string, comment: CommentRow): CommentView {
    const { attachments, links, ...rest } = comment;
    // Traefik strips /api/vacations on the way in, so it has to be put back on
    // the way out for the browser to be able to follow these.
    const base = `/api/vacations/${tripId}/proposals/${comment.proposalId}/comments/${comment.id}`;
    return {
      ...rest,
      attachments: attachments.map((attachment) => ({
        id: attachment.id,
        filename: attachment.filename,
        contentType: attachment.contentType,
        url: `${base}/attachments/${attachment.id}/content`,
      })),
      links: links.map((link) => ({
        id: link.id,
        url: link.url,
        status: link.status,
        siteName: link.siteName,
        title: link.title,
        description: link.description,
        imageUrl: link.imageUrl ? `${base}/links/${link.id}/image` : null,
      })),
    };
  }

  async deleteComment(
    identity: Identity,
    req: Request,
    tripId: string,
    proposalId: string,
    commentId: string,
  ): Promise<void> {
    const trip = await this.getTripOr404(tripId);
    const access = await this.authorize(identity.userId, req, trip);
    if (!access) throw new NotFoundException("Trip not found");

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

    this.live.emit(trip.id, {
      type: "comment.deleted",
      actorUserId: identity.userId,
      proposalId,
      commentId,
    });
  }

  /** Any member (owner or active share) can see the trip's access roster. */
  async listAccess(
    identity: Identity,
    req: Request,
    tripId: string,
  ): Promise<TripMember[]> {
    const trip = await this.getTripOr404(tripId);
    const access = await this.authorize(identity.userId, req, trip);
    if (!access) throw new NotFoundException("Trip not found");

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
   * The roster as the AI connector sees it: the same members as listAccess
   * (same access check, same sharing call), reduced to username and rights.
   * No Keycloak ids and no share ids leave the service this way.
   */
  async listAccessSummary(
    identity: Identity,
    req: Request,
    tripId: string,
  ): Promise<TripMemberSummaryList> {
    const members = await this.listAccess(identity, req, tripId);
    return {
      items: members.map((m) => ({
        username: m.username,
        role: m.owner ? "owner" : m.write ? "editor" : "viewer",
        canEdit: m.write,
      })),
      nextCursor: null,
    };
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
    const trip = await this.getOwnedTrip(ownerUserId, req, tripId);
    const share = await this.sharing.getShare(req, shareId);
    if (
      !share ||
      share.resourceType !== "trip" ||
      share.resourceId !== trip.id
    ) {
      throw new NotFoundException("Access grant not found for this trip");
    }

    await this.sharing.revokeShare(req, shareId);

    // Before the event, so nobody re-reads the trip on a cached grant.
    this.accessCache.invalidate(trip.id, share.granteeUserId);
    this.live.emit(trip.id, {
      type: "access.changed",
      actorUserId: ownerUserId,
    });

    this.notifyUser(share.granteeUserId, {
      channels: ["browser", "ntfy"],
      title: "Access removed",
      body: `Your access to "${trip.name}" was removed.`,
      contextKey: "vacations-access-revoked",
      data: { tripId: trip.id },
    });
  }

  /** Proposals and up/down votes only move while the trip is planning. */
  private assertPlanning(trip: Trip): void {
    if (trip.status === "LOCKED") {
      throw new ConflictException(
        "Trip is locked — a decision has already been made",
      );
    }
    if (trip.status === "RUNOFF") {
      throw new ConflictException(
        "A runoff is in progress — proposals and votes are frozen",
      );
    }
  }

  private assertInRunoff(trip: Trip): void {
    if (trip.status !== "RUNOFF") {
      throw new ConflictException("This trip has no runoff in progress");
    }
  }

  /**
   * The membership check on its own, for callers that only need the gate and
   * not the resource — the live event stream, which must authorise a viewer at
   * connect and then again periodically while the connection stays open.
   */
  async assertMember(
    identity: Identity,
    req: Request,
    tripId: string,
  ): Promise<Access> {
    const trip = await this.getTripOr404(tripId);
    const access = await this.authorize(identity.userId, req, trip);
    if (!access) throw new NotFoundException("Trip not found");
    return access;
  }

  /**
   * Owner has full access; anyone else needs an active nexus-sharing Share.
   * A member's answer is kept for 60 s (TripAccessCache); a refusal never is.
   */
  private async authorize(
    userId: string,
    req: Request,
    trip: Trip,
  ): Promise<Access | null> {
    if (trip.createdBy === userId) return { owner: true, write: true };
    let permissions = this.accessCache.get(trip.id, userId);
    if (!permissions) {
      permissions = (await this.sharing.checkAccess(req, trip.id)) ?? undefined;
      if (!permissions) return null;
      this.accessCache.set(trip.id, userId, permissions);
    }
    return { owner: false, write: permissions.write };
  }

  private async getTripOr404(tripId: string): Promise<Trip> {
    const trip = await this.prisma.trip.findUnique({ where: { id: tripId } });
    if (!trip) throw new NotFoundException("Trip not found");
    return trip;
  }

  /**
   * The trip, if this user owns it. A member may see the trip but not manage
   * it (403); anyone else gets the same 404 as for a trip that doesn't exist,
   * so trip ids can't be probed.
   */
  private async getOwnedTrip(
    ownerUserId: string,
    req: Request,
    tripId: string,
  ): Promise<Trip> {
    const trip = await this.getTripOr404(tripId);
    if (trip.createdBy === ownerUserId) return trip;
    if (!(await this.authorize(ownerUserId, req, trip))) {
      throw new NotFoundException("Trip not found");
    }
    throw new ForbiddenException("Only the trip owner can do this");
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

  /**
   * Kicks off an unfurl without letting it touch the response.
   *
   * `addComment` has already stored the comment by the time this runs, so
   * anything escaping here would fail a request whose work is done — and fail
   * it because of a third-party website. `resolveInBackground` is written not
   * to throw; this is the boundary that keeps that true if it ever changes.
   */
  private unfurlInBackground(
    linkId: string,
    url: string,
    onSettled?: () => void,
  ): void {
    try {
      this.linkPreviews.resolveInBackground(linkId, url, onSettled);
    } catch (err: unknown) {
      this.logger.warn(`Failed to start unfurl of ${url}: ${String(err)}`);
    }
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

  private mapRunoff(
    trip: Trip,
    finalistIds: string[],
    votes: RunoffVote[],
    access: Access,
    requestingUserId: string,
  ): RunoffView {
    const decided = trip.status === "LOCKED";
    const showTallies = decided || access.owner;
    const tallies = Object.fromEntries(finalistIds.map((id) => [id, 0]));
    for (const v of votes)
      tallies[v.proposalId] = (tallies[v.proposalId] ?? 0) + 1;

    return {
      finalistIds,
      votesCast: votes.length,
      myVote:
        votes.find((v) => v.userId === requestingUserId)?.proposalId ?? null,
      tallies: showTallies ? tallies : null,
      ...(trip.anonymousVoting
        ? {}
        : {
            voters: votes.map((v) => ({
              userId: v.userId,
              username: v.username,
            })),
            ...(decided
              ? {
                  results: votes.map((v) => ({
                    userId: v.userId,
                    username: v.username,
                    proposalId: v.proposalId,
                  })),
                }
              : {}),
          }),
    };
  }
}
