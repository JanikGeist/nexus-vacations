import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from "@nestjs/common";
import { Readable } from "stream";
import { mockDeep, type DeepMockProxy } from "jest-mock-extended";
import type { Request } from "express";
import { TripsService } from "../../src/trips/trips.service";
import { PrismaService } from "../../src/prisma/prisma.service";
import { SharingClient } from "../../src/sharing/sharing.client";
import { RealtimeClient } from "../../src/realtime/realtime.client";
import { DestinationsService } from "../../src/destinations/destinations.service";
import { NotificationsClient } from "../../src/notifications/notifications.client";
import { UserClient } from "../../src/user/user.client";
import { FilesClient } from "../../src/files/files.client";
import { LinkPreviewService } from "../../src/link-preview/link-preview.service";
import { TripEventBus, type TripEvent } from "../../src/live/trip-events";
import { TripAccessCache } from "../../src/trips/trip-access.cache";
import type { Identity } from "@nexusofconstructs/authz";

/** Flush the microtask queue so fire-and-forget notification chains settle. */
const flush = () => new Promise((resolve) => setImmediate(resolve));

const DESTINATION_INFO = {
  country: { code: "PT", name: "Portugal" },
  airport: {
    iata: "LIS",
    name: "Lisbon Portela Airport",
    country: "PT",
    distanceKm: 12,
  },
  distanceKm: 1200,
  measuredFrom: { iata: "HAM", name: "Hamburg Airport" },
  searchUrl: "https://www.skyscanner.de/transport/flights/de/pt/",
};

const req = { headers: {} } as unknown as Request;

function makeTrip(overrides: Record<string, unknown> = {}) {
  return {
    id: "trip-1",
    name: "Summer trip",
    createdBy: "owner-1",
    maxProposalsPerUser: null,
    anonymousVoting: false,
    originCountry: null,
    status: "PLANNING",
    lockedProposalId: null,
    chatRoomId: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

function makeProposal(overrides: Record<string, unknown> = {}) {
  return {
    id: "proposal-1",
    tripId: "trip-1",
    createdBy: "member-1",
    label: "Lisbon",
    lat: 38.7,
    lng: -9.1,
    isFinalist: false,
    createdAt: new Date(),
    votes: [],
    _count: { comments: 0 },
    ...overrides,
  };
}

function makeComment(overrides: Record<string, unknown> = {}) {
  return {
    id: "comment-1",
    proposalId: "proposal-1",
    userId: "member-1",
    username: "member",
    body: "Looks great!",
    createdAt: new Date(),
    attachments: [],
    links: [],
    ...overrides,
  };
}

/** A link found in a comment body, before it has been unfurled. */
function makeLink(overrides: Record<string, unknown> = {}) {
  return {
    id: "link-1",
    commentId: "comment-1",
    url: "https://www.instagram.com/p/ABC123/",
    status: "PENDING",
    siteName: null,
    title: null,
    description: null,
    imageUrl: null,
    resolvedAt: null,
    createdAt: new Date(),
    comment: { proposalId: "proposal-1" },
    ...overrides,
  };
}

function makeAttachment(overrides: Record<string, unknown> = {}) {
  return {
    id: "attachment-1",
    commentId: "comment-1",
    fileId: "file-1",
    filename: "beach.jpg",
    contentType: "image/jpeg",
    position: 0,
    createdAt: new Date(),
    comment: { proposalId: "proposal-1" },
    ...overrides,
  };
}

/** An image in nexus-files owned by the member who is attaching it. */
const OWNED_IMAGE = {
  ownerUserId: "member-1",
  filename: "beach.jpg",
  contentType: "image/jpeg",
};

const owner: Identity = {
  userId: "owner-1",
  email: "owner@example.com",
  username: "owner",
  roles: [],
};
const member: Identity = {
  userId: "member-1",
  email: "member@example.com",
  username: "member",
  roles: [],
};

describe("TripsService", () => {
  let service: TripsService;
  let prisma: DeepMockProxy<PrismaService>;
  let sharing: DeepMockProxy<SharingClient>;
  let realtime: DeepMockProxy<RealtimeClient>;
  let destinations: DeepMockProxy<DestinationsService>;
  let notifications: DeepMockProxy<NotificationsClient>;
  let users: DeepMockProxy<UserClient>;
  let files: DeepMockProxy<FilesClient>;
  let linkPreviews: DeepMockProxy<LinkPreviewService>;
  // Real, not mocked: the bus is a pure in-process emitter with no I/O, so
  // using it directly lets a test assert on what subscribers actually receive.
  let live: TripEventBus;
  let accessCache: TripAccessCache;

  beforeEach(() => {
    accessCache = new TripAccessCache();
    prisma = mockDeep<PrismaService>();
    sharing = mockDeep<SharingClient>();
    realtime = mockDeep<RealtimeClient>();
    realtime.openRoom.mockResolvedValue({ id: "room-1", title: "Sardinia" });
    destinations = mockDeep<DestinationsService>();
    notifications = mockDeep<NotificationsClient>();
    users = mockDeep<UserClient>();
    files = mockDeep<FilesClient>();
    linkPreviews = mockDeep<LinkPreviewService>();
    live = new TripEventBus();
    users.findUsername.mockResolvedValue("owner");
    destinations.describe.mockReturnValue(DESTINATION_INFO);
    sharing.listMembersAsService.mockResolvedValue([]);
    notifications.send.mockResolvedValue(undefined);
    // Interactive transactions run on the same mock.
    prisma.$transaction.mockImplementation(((fn: (tx: unknown) => unknown) =>
      fn(prisma)) as never);
    service = new TripsService(
      prisma,
      sharing,
      destinations,
      notifications,
      users,
      files,
      linkPreviews,
      live,
      realtime,
      accessCache,
    );
  });

  describe("membership cache", () => {
    beforeEach(() => {
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
    });

    afterEach(() => jest.useRealTimers());

    it("asks nexus-sharing once for a member's repeated requests", async () => {
      sharing.checkAccess.mockResolvedValue({ read: true, write: true });

      await service.assertMember(member, req, "trip-1");
      const second = await service.assertMember(member, req, "trip-1");

      expect(second).toEqual({ owner: false, write: true });
      expect(sharing.checkAccess).toHaveBeenCalledTimes(1);
    });

    it("never caches a refusal", async () => {
      sharing.checkAccess.mockResolvedValue(null);

      await expect(service.assertMember(member, req, "trip-1")).rejects.toThrow(
        NotFoundException,
      );
      await expect(service.assertMember(member, req, "trip-1")).rejects.toThrow(
        NotFoundException,
      );

      expect(sharing.checkAccess).toHaveBeenCalledTimes(2);
    });

    it("asks again once the minute is up", async () => {
      jest.useFakeTimers({ now: 1_000 });
      sharing.checkAccess.mockResolvedValue({ read: true, write: true });

      await service.assertMember(member, req, "trip-1");
      jest.setSystemTime(1_000 + 60_000);
      await service.assertMember(member, req, "trip-1");

      expect(sharing.checkAccess).toHaveBeenCalledTimes(2);
    });

    it("drops the revoked member's answer when the owner revokes them", async () => {
      sharing.checkAccess
        .mockResolvedValueOnce({ read: true, write: true })
        .mockResolvedValueOnce(null);
      sharing.getShare.mockResolvedValue({
        id: "share-1",
        resourceType: "trip",
        resourceId: "trip-1",
        granteeUserId: "member-1",
        granteeUsername: "member",
      });

      await service.assertMember(member, req, "trip-1");
      await service.revokeAccess("owner-1", req, "trip-1", "share-1");

      await expect(service.assertMember(member, req, "trip-1")).rejects.toThrow(
        NotFoundException,
      );
    });

    it("drops every answer on the trip when it is deleted", async () => {
      accessCache.set("trip-1", "member-1", { read: true, write: true });

      await service.delete("owner-1", req, "trip-1");

      expect(accessCache.get("trip-1", "member-1")).toBeUndefined();
    });
  });

  describe("createProposal", () => {
    it("skips nexus-sharing entirely for the trip owner", async () => {
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      prisma.proposal.count.mockResolvedValue(0);
      prisma.proposal.create.mockResolvedValue(makeProposal() as never);

      await service.createProposal(owner, req, "trip-1", { lat: 1, lng: 2 });

      expect(sharing.checkAccess).not.toHaveBeenCalled();
    });

    it("is a 404 for someone with no active share (the trip is not revealed)", async () => {
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      sharing.checkAccess.mockResolvedValue(null);

      await expect(
        service.createProposal(member, req, "trip-1", { lat: 1, lng: 2 }),
      ).rejects.toThrow(NotFoundException);
    });

    it("denies a read-only share (no write permission)", async () => {
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      sharing.checkAccess.mockResolvedValue({ read: true, write: false });

      await expect(
        service.createProposal(member, req, "trip-1", { lat: 1, lng: 2 }),
      ).rejects.toThrow(ForbiddenException);
    });

    it("rejects once maxProposalsPerUser is reached", async () => {
      prisma.trip.findUnique.mockResolvedValue(
        makeTrip({ maxProposalsPerUser: 2 }) as never,
      );
      sharing.checkAccess.mockResolvedValue({ read: true, write: true });
      prisma.proposal.count.mockResolvedValue(2);

      await expect(
        service.createProposal(member, req, "trip-1", { lat: 1, lng: 2 }),
      ).rejects.toThrow(ForbiddenException);
      expect(prisma.proposal.create).not.toHaveBeenCalled();
    });

    it("rejects new proposals once the trip is locked", async () => {
      prisma.trip.findUnique.mockResolvedValue(
        makeTrip({ status: "LOCKED" }) as never,
      );

      await expect(
        service.createProposal(owner, req, "trip-1", { lat: 1, lng: 2 }),
      ).rejects.toThrow(ConflictException);
    });
  });

  describe("get — anonymous voting", () => {
    it("omits the voter breakdown when anonymousVoting is on, keeping counts and myVote", async () => {
      prisma.trip.findUnique.mockResolvedValue(
        makeTrip({ anonymousVoting: true }) as never,
      );
      prisma.proposal.findMany.mockResolvedValue([
        makeProposal({
          votes: [
            { userId: "member-1", username: "member", value: "UP" },
            { userId: "member-2", username: "other", value: "DOWN" },
          ],
        }),
      ] as never);

      const result = await service.get(owner, req, "trip-1");

      expect(result.proposals[0]).toMatchObject({ upvotes: 1, downvotes: 1 });
      expect(result.proposals[0]).not.toHaveProperty("voters");
    });

    it("includes the voter breakdown when anonymousVoting is off", async () => {
      prisma.trip.findUnique.mockResolvedValue(
        makeTrip({ anonymousVoting: false }) as never,
      );
      prisma.proposal.findMany.mockResolvedValue([
        makeProposal({
          votes: [{ userId: "member-1", username: "member", value: "UP" }],
        }),
      ] as never);

      const result = await service.get(owner, req, "trip-1");

      expect(result.proposals[0]?.voters).toEqual([
        { userId: "member-1", username: "member", value: "UP" },
      ]);
    });

    it("reports the requester's own vote regardless of anonymity", async () => {
      prisma.trip.findUnique.mockResolvedValue(
        makeTrip({ anonymousVoting: true }) as never,
      );
      sharing.checkAccess.mockResolvedValue({ read: true, write: true });
      prisma.proposal.findMany.mockResolvedValue([
        makeProposal({
          votes: [{ userId: "member-1", username: "member", value: "DOWN" }],
        }),
      ] as never);

      const result = await service.get(member, req, "trip-1");

      expect(result.proposals[0]?.myVote).toBe("DOWN");
    });
  });

  describe("get — destination info, origin country, and comment count", () => {
    it("attaches destination info and comment count per proposal", async () => {
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      prisma.proposal.findMany.mockResolvedValue([
        makeProposal({ lat: 41.9, lng: 12.5, _count: { comments: 3 } }),
      ] as never);

      const result = await service.get(owner, req, "trip-1");

      // No stored origin and no override -> null, not a fallback guess.
      expect(destinations.describe).toHaveBeenCalledWith(null, 41.9, 12.5);
      expect(result.proposals[0]?.destination).toEqual(DESTINATION_INFO);
      expect(result.proposals[0]?.commentCount).toBe(3);
      expect(result.originCountry).toBeNull();
      expect(result.effectiveOriginCountry).toBeNull();
      expect(result.originOverridden).toBe(false);
    });

    it("uses the trip's stored origin country when no override is given", async () => {
      prisma.trip.findUnique.mockResolvedValue(
        makeTrip({ originCountry: "DE" }) as never,
      );
      prisma.proposal.findMany.mockResolvedValue([
        makeProposal({ lat: 41.9, lng: 12.5 }),
      ] as never);

      const result = await service.get(owner, req, "trip-1");

      expect(destinations.describe).toHaveBeenCalledWith("DE", 41.9, 12.5);
      // countryByCode() is the real function (a static dataset lookup, not
      // DI-injected), so this is the actual resolved name, not the mock.
      expect(result.originCountry).toEqual({ code: "DE", name: "Germany" });
      expect(result.originOverridden).toBe(false);
    });

    it("prefers a viewer's ?origin= override over the trip's stored value, without persisting it", async () => {
      prisma.trip.findUnique.mockResolvedValue(
        makeTrip({ originCountry: "DE" }) as never,
      );
      prisma.proposal.findMany.mockResolvedValue([
        makeProposal({ lat: 41.9, lng: 12.5 }),
      ] as never);

      const result = await service.get(owner, req, "trip-1", "PT");

      expect(destinations.describe).toHaveBeenCalledWith("PT", 41.9, 12.5);
      expect(result.originOverridden).toBe(true);
      expect(prisma.trip.update).not.toHaveBeenCalled();
    });

    it("rejects an override that isn't a known country code, before touching the database", async () => {
      await expect(service.get(owner, req, "trip-1", "ZZ")).rejects.toThrow(
        BadRequestException,
      );
      expect(prisma.trip.findUnique).not.toHaveBeenCalled();
    });
  });

  describe("comments", () => {
    it("lets any member (read-only share included) add a comment", async () => {
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      sharing.checkAccess.mockResolvedValue({ read: true, write: false });
      prisma.proposal.findUnique.mockResolvedValue(makeProposal() as never);
      prisma.comment.create.mockResolvedValue(makeComment() as never);

      await service.addComment(member, req, "trip-1", "proposal-1", {
        body: "Looks great!",
      });

      expect(prisma.comment.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: {
            proposalId: "proposal-1",
            userId: "member-1",
            username: "member",
            body: "Looks great!",
            attachments: { create: [] },
            links: { create: [] },
          },
        }),
      );
    });

    it("still allows comments after the trip is locked", async () => {
      prisma.trip.findUnique.mockResolvedValue(
        makeTrip({ status: "LOCKED" }) as never,
      );
      prisma.proposal.findUnique.mockResolvedValue(makeProposal() as never);
      prisma.comment.create.mockResolvedValue(makeComment() as never);

      await expect(
        service.addComment(owner, req, "trip-1", "proposal-1", {
          body: "Great choice!",
        }),
      ).resolves.toBeDefined();
    });

    it("is a 404 for commenting to a non-member (the trip is not revealed)", async () => {
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      sharing.checkAccess.mockResolvedValue(null);

      await expect(
        service.addComment(member, req, "trip-1", "proposal-1", {
          body: "Hi",
        }),
      ).rejects.toThrow(NotFoundException);
    });

    it("stores an attached photo and hands back a proxied URL, never a file id", async () => {
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      sharing.checkAccess.mockResolvedValue({ read: true, write: false });
      prisma.proposal.findUnique.mockResolvedValue(makeProposal() as never);
      files.describe.mockResolvedValue(OWNED_IMAGE);
      prisma.comment.create.mockResolvedValue(
        makeComment({ attachments: [makeAttachment()] }) as never,
      );

      const comment = await service.addComment(
        member,
        req,
        "trip-1",
        "proposal-1",
        { body: "Look at this", photoFileIds: ["file-1"] },
      );

      expect(prisma.comment.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            attachments: {
              create: [
                {
                  fileId: "file-1",
                  filename: "beach.jpg",
                  contentType: "image/jpeg",
                  position: 0,
                },
              ],
            },
          }),
        }),
      );
      expect(comment.attachments[0]?.url).toBe(
        "/api/vacations/trip-1/proposals/proposal-1/comments/comment-1/attachments/attachment-1/content",
      );
      expect(JSON.stringify(comment.attachments)).not.toContain("file-1");
    });

    it("refuses a file the commenter does not own", async () => {
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      sharing.checkAccess.mockResolvedValue({ read: true, write: false });
      prisma.proposal.findUnique.mockResolvedValue(makeProposal() as never);
      files.describe.mockResolvedValue({
        ...OWNED_IMAGE,
        ownerUserId: "somebody-else",
      });

      await expect(
        service.addComment(member, req, "trip-1", "proposal-1", {
          body: "Sneaky",
          photoFileIds: ["file-1"],
        }),
      ).rejects.toThrow(ForbiddenException);
      expect(prisma.comment.create).not.toHaveBeenCalled();
    });

    it("refuses a file that is not an image", async () => {
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      sharing.checkAccess.mockResolvedValue({ read: true, write: false });
      prisma.proposal.findUnique.mockResolvedValue(makeProposal() as never);
      files.describe.mockResolvedValue({
        ...OWNED_IMAGE,
        contentType: "application/pdf",
      });

      await expect(
        service.addComment(member, req, "trip-1", "proposal-1", {
          photoFileIds: ["file-1"],
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it("refuses a file that no longer exists", async () => {
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      sharing.checkAccess.mockResolvedValue({ read: true, write: false });
      prisma.proposal.findUnique.mockResolvedValue(makeProposal() as never);
      files.describe.mockResolvedValue(null);

      await expect(
        service.addComment(member, req, "trip-1", "proposal-1", {
          photoFileIds: ["file-1"],
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it("rejects a comment with neither text nor a photo", async () => {
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      sharing.checkAccess.mockResolvedValue({ read: true, write: false });
      prisma.proposal.findUnique.mockResolvedValue(makeProposal() as never);

      await expect(
        service.addComment(member, req, "trip-1", "proposal-1", {
          body: "   ",
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it("accepts a photo with no text and says so in the notification", async () => {
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      sharing.checkAccess.mockResolvedValue({ read: true, write: false });
      prisma.proposal.findUnique.mockResolvedValue(
        makeProposal({ createdBy: "member-2" }) as never,
      );
      files.describe.mockResolvedValue(OWNED_IMAGE);
      prisma.comment.create.mockResolvedValue(
        makeComment({ body: "", attachments: [makeAttachment()] }) as never,
      );

      await service.addComment(member, req, "trip-1", "proposal-1", {
        photoFileIds: ["file-1"],
      });
      await flush();

      expect(notifications.send.mock.calls[0]![0].body).toBe(
        "member: \u{1F4F7} Photo",
      );
    });

    it("treats the same file picked twice as one attachment", async () => {
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      sharing.checkAccess.mockResolvedValue({ read: true, write: false });
      prisma.proposal.findUnique.mockResolvedValue(makeProposal() as never);
      files.describe.mockResolvedValue(OWNED_IMAGE);
      prisma.comment.create.mockResolvedValue(
        makeComment({ attachments: [makeAttachment()] }) as never,
      );

      await service.addComment(member, req, "trip-1", "proposal-1", {
        photoFileIds: ["file-1", "file-1"],
      });

      expect(files.describe).toHaveBeenCalledTimes(1);
    });

    it("streams an attachment to a member who does not own the file", async () => {
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      sharing.checkAccess.mockResolvedValue({ read: true, write: false });
      prisma.proposal.findUnique.mockResolvedValue(makeProposal() as never);
      prisma.commentAttachment.findUnique.mockResolvedValue(
        makeAttachment() as never,
      );
      files.stream.mockResolvedValue({
        body: Readable.from(["bytes"]),
        contentType: "image/jpeg",
        contentLength: 5,
      });

      const content = await service.streamAttachment(
        member,
        req,
        "trip-1",
        "proposal-1",
        "comment-1",
        "attachment-1",
      );

      expect(content.filename).toBe("beach.jpg");
      expect(files.stream).toHaveBeenCalledWith("file-1");
    });

    it("is a 404 for streaming an attachment to a non-member (the trip is not revealed)", async () => {
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      sharing.checkAccess.mockResolvedValue(null);

      await expect(
        service.streamAttachment(
          member,
          req,
          "trip-1",
          "proposal-1",
          "comment-1",
          "attachment-1",
        ),
      ).rejects.toThrow(NotFoundException);
      expect(files.stream).not.toHaveBeenCalled();
    });

    it("404s an attachment reached through the wrong comment", async () => {
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      prisma.proposal.findUnique.mockResolvedValue(makeProposal() as never);
      prisma.commentAttachment.findUnique.mockResolvedValue(
        makeAttachment({ commentId: "another-comment" }) as never,
      );

      await expect(
        service.streamAttachment(
          owner,
          req,
          "trip-1",
          "proposal-1",
          "comment-1",
          "attachment-1",
        ),
      ).rejects.toThrow(NotFoundException);
    });

    it("404s when the uploader has deleted the underlying file", async () => {
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      prisma.proposal.findUnique.mockResolvedValue(makeProposal() as never);
      prisma.commentAttachment.findUnique.mockResolvedValue(
        makeAttachment() as never,
      );
      files.stream.mockResolvedValue(null);

      await expect(
        service.streamAttachment(
          owner,
          req,
          "trip-1",
          "proposal-1",
          "comment-1",
          "attachment-1",
        ),
      ).rejects.toThrow(NotFoundException);
    });

    it("unfurls the first link in a comment body", async () => {
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      sharing.checkAccess.mockResolvedValue({ read: true, write: false });
      prisma.proposal.findUnique.mockResolvedValue(makeProposal() as never);
      prisma.comment.create.mockResolvedValue(
        makeComment({ links: [makeLink()] }) as never,
      );

      const view = await service.addComment(
        member,
        req,
        "trip-1",
        "proposal-1",
        { body: "Look at this https://www.instagram.com/p/ABC123/" },
      );

      expect(prisma.comment.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            links: {
              create: [{ url: "https://www.instagram.com/p/ABC123/" }],
            },
          }),
        }),
      );
      expect(linkPreviews.resolveInBackground).toHaveBeenCalledWith(
        "link-1",
        "https://www.instagram.com/p/ABC123/",
        // The settle hook — how the finished card reaches open threads.
        expect.any(Function),
      );
      // PENDING is what the thread renders a placeholder against; the image
      // route is only offered once the unfurl has actually found one.
      expect(view.links[0]).toMatchObject({
        status: "PENDING",
        imageUrl: null,
      });
    });

    it("points a resolved link's image at this service, never at the origin", async () => {
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      sharing.checkAccess.mockResolvedValue({ read: true, write: false });
      prisma.proposal.findUnique.mockResolvedValue(makeProposal() as never);
      prisma.comment.create.mockResolvedValue(
        makeComment({
          links: [
            makeLink({
              status: "READY",
              imageUrl: "https://scontent.cdninstagram.com/v/t51/photo.jpg",
            }),
          ],
        }) as never,
      );

      const view = await service.addComment(
        member,
        req,
        "trip-1",
        "proposal-1",
        { body: "https://www.instagram.com/p/ABC123/" },
      );

      expect(view.links[0]?.imageUrl).toBe(
        "/api/vacations/trip-1/proposals/proposal-1/comments/comment-1/links/link-1/image",
      );
      expect(JSON.stringify(view)).not.toContain("cdninstagram.com");
    });

    it("does not unfurl a comment with no link in it", async () => {
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      sharing.checkAccess.mockResolvedValue({ read: true, write: false });
      prisma.proposal.findUnique.mockResolvedValue(makeProposal() as never);
      prisma.comment.create.mockResolvedValue(makeComment() as never);

      await service.addComment(member, req, "trip-1", "proposal-1", {
        body: "Looks great!",
      });

      expect(linkPreviews.resolveInBackground).not.toHaveBeenCalled();
    });

    /**
     * Posting must not depend on a third-party site being reachable. The
     * rejected-promise half of that guarantee belongs to resolveInBackground
     * and is covered against the real implementation in its own suite; this is
     * the synchronous boundary in addComment.
     */
    it("still posts the comment when the unfurler throws", async () => {
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      sharing.checkAccess.mockResolvedValue({ read: true, write: false });
      prisma.proposal.findUnique.mockResolvedValue(makeProposal() as never);
      prisma.comment.create.mockResolvedValue(
        makeComment({ links: [makeLink()] }) as never,
      );
      linkPreviews.resolveInBackground.mockImplementation(() => {
        throw new Error("instagram is down");
      });

      await expect(
        service.addComment(member, req, "trip-1", "proposal-1", {
          body: "https://www.instagram.com/p/ABC123/",
        }),
      ).resolves.toBeDefined();
    });

    it("streams a link preview image to a member", async () => {
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      sharing.checkAccess.mockResolvedValue({ read: true, write: false });
      prisma.proposal.findUnique.mockResolvedValue(makeProposal() as never);
      prisma.commentLink.findUnique.mockResolvedValue(makeLink() as never);
      linkPreviews.fetchImage.mockResolvedValue({
        body: Buffer.from([0xff, 0xd8]),
        contentType: "image/jpeg",
      });

      const image = await service.streamLinkImage(
        member,
        req,
        "trip-1",
        "proposal-1",
        "comment-1",
        "link-1",
      );

      expect(image.contentType).toBe("image/jpeg");
    });

    it("is a 404 for a link preview image to a non-member (the trip is not revealed)", async () => {
      // Everything else lines up and has an image: only membership refuses.
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      prisma.proposal.findUnique.mockResolvedValue(makeProposal() as never);
      prisma.commentLink.findUnique.mockResolvedValue(makeLink() as never);
      linkPreviews.fetchImage.mockResolvedValue({
        body: Buffer.from("png"),
        contentType: "image/png",
      });
      sharing.checkAccess.mockResolvedValue(null);

      await expect(
        service.streamLinkImage(
          member,
          req,
          "trip-1",
          "proposal-1",
          "comment-1",
          "link-1",
        ),
      ).rejects.toThrow(NotFoundException);
      expect(linkPreviews.fetchImage).not.toHaveBeenCalled();
    });

    /** Same trap as the attachment route: the ids have to line up. */
    it("404s a link preview reached through the wrong comment", async () => {
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      prisma.proposal.findUnique.mockResolvedValue(makeProposal() as never);
      prisma.commentLink.findUnique.mockResolvedValue(
        makeLink({ commentId: "another-comment" }) as never,
      );

      await expect(
        service.streamLinkImage(
          owner,
          req,
          "trip-1",
          "proposal-1",
          "comment-1",
          "link-1",
        ),
      ).rejects.toThrow(NotFoundException);
      expect(linkPreviews.fetchImage).not.toHaveBeenCalled();
    });

    it("404s a link preview reached through the wrong proposal", async () => {
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      prisma.proposal.findUnique.mockResolvedValue(makeProposal() as never);
      prisma.commentLink.findUnique.mockResolvedValue(
        makeLink({ comment: { proposalId: "another-proposal" } }) as never,
      );

      await expect(
        service.streamLinkImage(
          owner,
          req,
          "trip-1",
          "proposal-1",
          "comment-1",
          "link-1",
        ),
      ).rejects.toThrow(NotFoundException);
    });

    it("404s when the source has stopped serving the image", async () => {
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      prisma.proposal.findUnique.mockResolvedValue(makeProposal() as never);
      prisma.commentLink.findUnique.mockResolvedValue(makeLink() as never);
      linkPreviews.fetchImage.mockResolvedValue(null);

      await expect(
        service.streamLinkImage(
          owner,
          req,
          "trip-1",
          "proposal-1",
          "comment-1",
          "link-1",
        ),
      ).rejects.toThrow(NotFoundException);
    });

    it("lets the trip owner delete another member's comment", async () => {
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      prisma.comment.findUnique.mockResolvedValue(makeComment() as never);

      await service.deleteComment(
        owner,
        req,
        "trip-1",
        "proposal-1",
        "comment-1",
      );

      expect(prisma.comment.delete).toHaveBeenCalledWith({
        where: { id: "comment-1" },
      });
    });

    it("denies deleting someone else's comment if you're not the owner", async () => {
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      sharing.checkAccess.mockResolvedValue({ read: true, write: true });
      prisma.comment.findUnique.mockResolvedValue(makeComment() as never);

      await expect(
        service.deleteComment(
          { ...member, userId: "member-2" },
          req,
          "trip-1",
          "proposal-1",
          "comment-1",
        ),
      ).rejects.toThrow(ForbiddenException);
    });

    it("404s when the comment doesn't belong to the given proposal", async () => {
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      prisma.comment.findUnique.mockResolvedValue(
        makeComment({ proposalId: "other-proposal" }) as never,
      );

      await expect(
        service.deleteComment(owner, req, "trip-1", "proposal-1", "comment-1"),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe("notifications", () => {
    it("notifies every member except the proposer on a new proposal", async () => {
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      sharing.checkAccess.mockResolvedValue({ read: true, write: true });
      prisma.proposal.count.mockResolvedValue(0);
      prisma.proposal.create.mockResolvedValue(makeProposal() as never);
      sharing.listMembersAsService.mockResolvedValue([
        {
          shareId: "share-1",
          userId: "member-1",
          username: "member",
          write: true,
          owner: false,
        },
        {
          shareId: "share-2",
          userId: "member-2",
          username: "other",
          write: false,
          owner: false,
        },
      ]);

      await service.createProposal(member, req, "trip-1", { lat: 1, lng: 2 });
      await flush();

      const recipients = notifications.send.mock.calls.map(
        (c) => c[0].recipientUserId,
      );
      expect(recipients.sort()).toEqual(["member-2", "owner-1"]);
      expect(recipients).not.toContain("member-1"); // the proposer
    });

    it("notifies the proposal author (not the whole trip) on a new comment", async () => {
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      sharing.checkAccess.mockResolvedValue({ read: true, write: false });
      prisma.proposal.findUnique.mockResolvedValue(
        makeProposal({ createdBy: "member-2" }) as never,
      );
      prisma.comment.create.mockResolvedValue(makeComment() as never);

      await service.addComment(member, req, "trip-1", "proposal-1", {
        body: "Nice!",
      });
      await flush();

      expect(sharing.listMembersAsService).not.toHaveBeenCalled();
      expect(notifications.send).toHaveBeenCalledTimes(1);
      expect(notifications.send.mock.calls[0]![0].recipientUserId).toBe(
        "member-2",
      );
      // Stored in the comment's transaction.
      expect(notifications.send.mock.calls[0]![1]).toBe(prisma);
    });

    it("fails the comment when its notification cannot be stored with it", async () => {
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      sharing.checkAccess.mockResolvedValue({ read: true, write: false });
      prisma.proposal.findUnique.mockResolvedValue(
        makeProposal({ createdBy: "member-2" }) as never,
      );
      prisma.comment.create.mockResolvedValue(makeComment() as never);
      notifications.send.mockRejectedValue(new Error("outbox insert failed"));

      await expect(
        service.addComment(member, req, "trip-1", "proposal-1", {
          body: "Nice!",
        }),
      ).rejects.toThrow("outbox insert failed");
    });

    it("skips the comment notification when commenting on your own proposal", async () => {
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      sharing.checkAccess.mockResolvedValue({ read: true, write: false });
      prisma.proposal.findUnique.mockResolvedValue(
        makeProposal({ createdBy: "member-1" }) as never,
      );
      prisma.comment.create.mockResolvedValue(makeComment() as never);

      await service.addComment(member, req, "trip-1", "proposal-1", {
        body: "Note to self",
      });
      await flush();

      expect(notifications.send).not.toHaveBeenCalled();
    });

    it("notifies all members (not the owner) when a trip is locked", async () => {
      const trip = makeTrip();
      prisma.trip.findUnique.mockResolvedValue(trip as never);
      prisma.proposal.findUnique.mockResolvedValue(makeProposal() as never);
      prisma.trip.update.mockResolvedValue({
        ...trip,
        status: "LOCKED",
      } as never);
      sharing.listMembersAsService.mockResolvedValue([
        {
          shareId: "share-1",
          userId: "member-1",
          username: "member",
          write: true,
          owner: false,
        },
      ]);

      await service.lock("owner-1", req, "trip-1", {
        proposalId: "proposal-1",
      });
      await flush();

      const recipients = notifications.send.mock.calls.map(
        (c) => c[0].recipientUserId,
      );
      expect(recipients).toEqual(["member-1"]);
    });

    it("notifies all members when a trip is unlocked", async () => {
      const trip = makeTrip({ status: "LOCKED" });
      prisma.trip.findUnique.mockResolvedValue(trip as never);
      prisma.$transaction.mockResolvedValue([
        {},
        {},
        { ...trip, status: "PLANNING" },
      ] as never);
      sharing.listMembersAsService.mockResolvedValue([
        {
          shareId: "share-1",
          userId: "member-1",
          username: "member",
          write: true,
          owner: false,
        },
      ]);

      await service.unlock("owner-1", req, "trip-1");
      await flush();

      const recipients = notifications.send.mock.calls.map(
        (c) => c[0].recipientUserId,
      );
      expect(recipients).toEqual(["member-1"]);
    });

    it("never lets a notifications-service failure break the triggering action", async () => {
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      prisma.proposal.count.mockResolvedValue(0);
      prisma.proposal.create.mockResolvedValue(makeProposal() as never);
      sharing.listMembersAsService.mockRejectedValue(
        new Error("nexus-sharing down"),
      );

      await expect(
        service.createProposal(owner, req, "trip-1", { lat: 1, lng: 2 }),
      ).resolves.toBeDefined();
    });
  });

  describe("list — decided trips name their destination", () => {
    it("attaches the winning proposal to a locked trip", async () => {
      sharing.listGrantedTripIds.mockResolvedValue([]);
      prisma.trip.findMany.mockResolvedValue([
        makeTrip({ id: "t-1", status: "LOCKED", lockedProposalId: "p-1" }),
        makeTrip({ id: "t-2" }),
      ] as never);
      prisma.proposal.findMany.mockResolvedValue([
        { id: "p-1", label: "Lisbon", lat: 38.72, lng: -9.14 },
      ] as never);

      const { items: result } = await service.list("owner-1", req, {});

      expect(result[0]?.lockedProposal).toEqual({
        id: "p-1",
        label: "Lisbon",
        lat: 38.72,
        lng: -9.14,
      });
      // A trip still being planned has no destination to show.
      expect(result[1]?.lockedProposal).toBeNull();
    });

    it("resolves every winner in one query, not one per trip", async () => {
      sharing.listGrantedTripIds.mockResolvedValue([]);
      prisma.trip.findMany.mockResolvedValue([
        makeTrip({ id: "t-1", status: "LOCKED", lockedProposalId: "p-1" }),
        makeTrip({ id: "t-2", status: "LOCKED", lockedProposalId: "p-2" }),
      ] as never);
      prisma.proposal.findMany.mockResolvedValue([
        { id: "p-1", label: "Lisbon", lat: 1, lng: 2 },
        { id: "p-2", label: null, lat: 3, lng: 4 },
      ] as never);

      const { items: result } = await service.list("owner-1", req, {});

      expect(prisma.proposal.findMany).toHaveBeenCalledTimes(1);
      expect(result.map((t) => t.lockedProposal?.id)).toEqual(["p-1", "p-2"]);
    });

    it("skips the extra query when nothing is locked", async () => {
      sharing.listGrantedTripIds.mockResolvedValue([]);
      prisma.trip.findMany.mockResolvedValue([makeTrip()] as never);

      await service.list("owner-1", req, {});

      expect(prisma.proposal.findMany).not.toHaveBeenCalled();
    });

    it("pages newest first, with the id as tie-breaker", async () => {
      sharing.listGrantedTripIds.mockResolvedValue(["shared-1"]);
      prisma.trip.findMany.mockResolvedValue([
        makeTrip({ id: "t-1" }),
        makeTrip({ id: "t-2" }),
        makeTrip({ id: "t-3" }),
      ] as never);

      const page = await service.list("owner-1", req, {
        cursor: "t-0",
        limit: 2,
      });

      expect(prisma.trip.findMany).toHaveBeenCalledWith({
        where: {
          OR: [{ createdBy: "owner-1" }, { id: { in: ["shared-1"] } }],
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 3,
        cursor: { id: "t-0" },
        skip: 1,
      });
      expect(page.items.map((t) => t.id)).toEqual(["t-1", "t-2"]);
      expect(page.nextCursor).toBe("t-2");
    });

    it("survives a locked proposal that no longer exists", async () => {
      sharing.listGrantedTripIds.mockResolvedValue([]);
      prisma.trip.findMany.mockResolvedValue([
        makeTrip({ status: "LOCKED", lockedProposalId: "gone" }),
      ] as never);
      prisma.proposal.findMany.mockResolvedValue([] as never);

      const { items: result } = await service.list("owner-1", req, {});

      expect(result[0]?.lockedProposal).toBeNull();
    });
  });

  describe("provisioning a trip", () => {
    // Two other services have to hear about a new trip. nexus-sharing needs an
    // owner of record — it refuses to create a share for a resource whose owner
    // it was never told about, and an owner holds no share of their own — and
    // nexus-realtime needs to open the chat room.

    beforeEach(() => {
      prisma.trip.create.mockResolvedValue(makeTrip() as never);
      prisma.trip.update.mockResolvedValue(
        makeTrip({ chatRoomId: "room-1" }) as never,
      );
    });

    it("declares the creator the owner of a new trip", async () => {
      await service.create("owner-1", { name: "Sardinia" });

      expect(sharing.setResourceOwner).toHaveBeenCalledWith(
        "trip-1",
        "owner-1",
      );
    });

    it("opens the chat room and caches its id on the trip", async () => {
      const result = await service.create("owner-1", { name: "Sardinia" });

      expect(realtime.openRoom).toHaveBeenCalledWith({
        sourceType: "trip",
        sourceId: "trip-1",
        title: "Summer trip",
        createdBy: "owner-1",
      });
      expect(result.chatRoomId).toBe("room-1");
    });

    it("registers ownership before opening the room", async () => {
      // Otherwise a run where only the room lands opens a chat that its own
      // owner cannot enter.
      const order: string[] = [];
      sharing.setResourceOwner.mockImplementation(async () => {
        order.push("owner");
      });
      realtime.openRoom.mockImplementation(async () => {
        order.push("room");
        return { id: "room-1", title: "Summer trip" };
      });

      await service.create("owner-1", { name: "Sardinia" });

      expect(order).toEqual(["owner", "room"]);
    });

    it("still returns the trip when registering ownership fails", async () => {
      // An unprovisioned trip is repaired by re-running the backfill or
      // POST /:tripId/chat. A create that 500s because another service hiccuped
      // is simply lost.
      sharing.setResourceOwner.mockRejectedValue(
        new Error("nexus-sharing down"),
      );

      await expect(
        service.create("owner-1", { name: "Sardinia" }),
      ).resolves.toMatchObject({ id: "trip-1" });
    });

    it("returns a trip with no chat room when nexus-realtime is down", async () => {
      realtime.openRoom.mockRejectedValue(new Error("nexus-realtime down"));

      const result = await service.create("owner-1", { name: "Sardinia" });

      expect(result.chatRoomId).toBeNull();
      expect(prisma.trip.update).not.toHaveBeenCalled();
    });

    it("does not rewrite chatRoomId when it already points at that room", async () => {
      prisma.trip.create.mockResolvedValue(
        makeTrip({ chatRoomId: "room-1" }) as never,
      );

      await service.create("owner-1", { name: "Sardinia" });

      expect(prisma.trip.update).not.toHaveBeenCalled();
    });
  });

  describe("ensureChatRoom", () => {
    it("is a 404 for a non-member (the trip is not revealed)", async () => {
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      sharing.checkAccess.mockResolvedValue(null);

      await expect(
        service.ensureChatRoom(member, req, "trip-1"),
      ).rejects.toThrow(NotFoundException);
    });

    it("opens the room for any member, owned by the trip's creator", async () => {
      // Any member may heal a missing room, but the owner of record is always
      // the trip's creator, never whoever happened to open the drawer.
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      prisma.trip.update.mockResolvedValue(
        makeTrip({ chatRoomId: "room-1" }) as never,
      );
      sharing.checkAccess.mockResolvedValue({ read: true, write: false });

      await expect(
        service.ensureChatRoom(member, req, "trip-1"),
      ).resolves.toEqual({ chatRoomId: "room-1" });

      expect(sharing.setResourceOwner).toHaveBeenCalledWith(
        "trip-1",
        "owner-1",
      );
      expect(realtime.openRoom).toHaveBeenCalledWith(
        expect.objectContaining({ createdBy: "owner-1" }),
      );
    });
  });

  describe("rename / delete", () => {
    it("lets the owner rename a trip", async () => {
      const trip = makeTrip();
      prisma.trip.findUnique.mockResolvedValue(trip as never);
      prisma.trip.update.mockResolvedValue({
        ...trip,
        name: "Winter trip",
      } as never);

      const result = await service.rename("owner-1", req, "trip-1", {
        name: "Winter trip",
      });

      expect(result.name).toBe("Winter trip");
      expect(prisma.trip.update).toHaveBeenCalledWith({
        where: { id: "trip-1" },
        data: { name: "Winter trip" },
      });
    });

    it("denies renaming to a non-owner", async () => {
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      // A member: may see the trip, may not manage it.
      sharing.checkAccess.mockResolvedValue({ read: true, write: true });

      await expect(
        service.rename("member-1", req, "trip-1", { name: "Hijacked" }),
      ).rejects.toThrow(ForbiddenException);
      expect(prisma.trip.update).not.toHaveBeenCalled();
    });

    it("revokes every share before deleting, so no dangling grants remain", async () => {
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      sharing.listMembersAsService.mockResolvedValue([
        {
          shareId: "share-1",
          userId: "member-1",
          username: "member",
          write: true,
          owner: false,
        },
        {
          shareId: "share-2",
          userId: "member-2",
          username: "other",
          write: false,
          owner: false,
        },
      ]);

      await service.delete("owner-1", req, "trip-1");
      await flush();

      // One call for all of them, not one per member.
      expect(sharing.revokeAllForTrip).toHaveBeenCalledTimes(1);
      expect(sharing.revokeAllForTrip).toHaveBeenCalledWith("trip-1");
      expect(sharing.revokeShare).not.toHaveBeenCalled();
      expect(prisma.trip.delete).toHaveBeenCalledWith({
        where: { id: "trip-1" },
      });

      const recipients = notifications.send.mock.calls.map(
        (c) => c[0].recipientUserId,
      );
      expect(recipients.sort()).toEqual(["member-1", "member-2"]);
    });

    it("still deletes the trip when nexus-sharing is unreachable", async () => {
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      sharing.listMembersAsService.mockRejectedValue(
        new Error("nexus-sharing down"),
      );
      sharing.revokeAllForTrip.mockRejectedValue(
        new Error("nexus-sharing down"),
      );

      await expect(
        service.delete("owner-1", req, "trip-1"),
      ).resolves.toBeUndefined();
      expect(prisma.trip.delete).toHaveBeenCalled();
    });

    it("still revokes every share when the member listing fails", async () => {
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      sharing.listMembersAsService.mockRejectedValue(
        new Error("nexus-sharing hiccup"),
      );

      await service.delete("owner-1", req, "trip-1");

      expect(sharing.revokeAllForTrip).toHaveBeenCalledWith("trip-1");
    });

    it("is a 404 for an outsider renaming (the trip is not revealed)", async () => {
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      sharing.checkAccess.mockResolvedValue(null);

      await expect(
        service.rename("stranger-1", req, "trip-1", { name: "Hijacked" }),
      ).rejects.toThrow(NotFoundException);
      expect(prisma.trip.update).not.toHaveBeenCalled();
    });

    it("denies deleting to a non-owner", async () => {
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      // A member: may see the trip, may not manage it.
      sharing.checkAccess.mockResolvedValue({ read: true, write: true });

      await expect(service.delete("member-1", req, "trip-1")).rejects.toThrow(
        ForbiddenException,
      );
      expect(prisma.trip.delete).not.toHaveBeenCalled();
    });
  });

  describe("provisionTripAsService", () => {
    it("reports an owner of record that didn't land, even with a room", async () => {
      // The backfill's only way to tell this trip still needs a re-run.
      sharing.setResourceOwner.mockRejectedValue(
        new Error("nexus-sharing down"),
      );
      prisma.trip.update.mockResolvedValue(
        makeTrip({ chatRoomId: "room-1" }) as never,
      );

      const result = await service.provisionTripAsService(makeTrip() as never);

      expect(result.ownerRegistered).toBe(false);
      expect(result.trip.chatRoomId).toBe("room-1");
    });

    it("reports a fully provisioned trip", async () => {
      prisma.trip.update.mockResolvedValue(
        makeTrip({ chatRoomId: "room-1" }) as never,
      );

      await expect(
        service.provisionTripAsService(makeTrip() as never),
      ).resolves.toMatchObject({
        ownerRegistered: true,
        trip: { chatRoomId: "room-1" },
      });
    });
  });

  describe("trip lifecycle reaches the chat room", () => {
    it("re-asserts the room title when the trip is renamed", async () => {
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      prisma.trip.update.mockResolvedValue(
        makeTrip({ name: "Winter trip" }) as never,
      );

      await service.rename("owner-1", req, "trip-1", { name: "Winter trip" });
      await flush();

      expect(realtime.openRoom).toHaveBeenCalledWith({
        sourceType: "trip",
        sourceId: "trip-1",
        title: "Winter trip",
        createdBy: "owner-1",
      });
    });

    it("keeps the chat room and the owner of record when the trip delete fails", async () => {
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      prisma.trip.delete.mockRejectedValue(new Error("db down"));

      await expect(service.delete("owner-1", req, "trip-1")).rejects.toThrow(
        "db down",
      );

      expect(realtime.deleteRoom).not.toHaveBeenCalled();
      expect(sharing.clearResourceOwner).not.toHaveBeenCalled();
    });

    it("closes the room and clears ownership once the trip is deleted", async () => {
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);

      await service.delete("owner-1", req, "trip-1");

      expect(realtime.deleteRoom).toHaveBeenCalledWith("trip", "trip-1");
      expect(sharing.clearResourceOwner).toHaveBeenCalledWith("trip-1");
      expect(prisma.trip.delete).toHaveBeenCalledWith({
        where: { id: "trip-1" },
      });
    });

    it("deletes the trip even when both cleanups fail", async () => {
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      realtime.deleteRoom.mockRejectedValue(new Error("nexus-realtime down"));
      sharing.clearResourceOwner.mockRejectedValue(
        new Error("nexus-sharing down"),
      );

      await service.delete("owner-1", req, "trip-1");

      // One failing must not skip the other, and neither may block deleting
      // your own trip.
      expect(sharing.clearResourceOwner).toHaveBeenCalled();
      expect(prisma.trip.delete).toHaveBeenCalledWith({
        where: { id: "trip-1" },
      });
    });
  });

  describe("access management", () => {
    it("lets any member view the access roster, authorised by their own session", async () => {
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      sharing.checkAccess.mockResolvedValue({ read: true, write: false });
      sharing.listMembersAsUser.mockResolvedValue([
        {
          shareId: "share-1",
          userId: "member-1",
          username: "member",
          write: false,
          owner: false,
        },
      ]);

      users.findUsername.mockResolvedValue("owner");

      const result = await service.listAccess(member, req, "trip-1");

      // The owner leads the roster: they always have access but hold no share,
      // so nexus-sharing alone can never report them.
      expect(result).toEqual([
        {
          shareId: null,
          userId: "owner-1",
          username: "owner",
          write: true,
          owner: true,
        },
        {
          shareId: "share-1",
          userId: "member-1",
          username: "member",
          write: false,
          owner: false,
        },
      ]);
      // The roster must not burn a service token — nexus-sharing authorises it
      // from the caller's relayed identity instead.
      expect(sharing.listMembersAsUser).toHaveBeenCalledWith(req, "trip-1");
      expect(sharing.listMembersAsService).not.toHaveBeenCalled();
    });

    it("uses the caller's own name for the owner without a lookup", async () => {
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      sharing.listMembersAsUser.mockResolvedValue([]);

      const result = await service.listAccess(owner, req, "trip-1");

      expect(result[0]).toMatchObject({ username: "owner", owner: true });
      expect(users.findUsername).not.toHaveBeenCalled();
    });

    it("still lists the owner when their name cannot be resolved", async () => {
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      sharing.checkAccess.mockResolvedValue({ read: true, write: false });
      sharing.listMembersAsUser.mockResolvedValue([]);
      users.findUsername.mockResolvedValue(null);

      const result = await service.listAccess(member, req, "trip-1");

      expect(result).toHaveLength(1);
      expect(result[0]).toMatchObject({ userId: "owner-1", owner: true });
    });

    it("does not list the owner twice if the trip was shared back to them", async () => {
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      sharing.checkAccess.mockResolvedValue({ read: true, write: false });
      users.findUsername.mockResolvedValue("owner");
      sharing.listMembersAsUser.mockResolvedValue([
        {
          shareId: "share-x",
          userId: "owner-1",
          username: "owner",
          write: true,
          owner: false,
        },
      ]);

      const result = await service.listAccess(member, req, "trip-1");

      expect(result).toHaveLength(1);
      expect(result[0]?.owner).toBe(true);
    });

    it("is a 404 for viewing the access roster to a non-member (the trip is not revealed)", async () => {
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      sharing.checkAccess.mockResolvedValue(null);

      await expect(service.listAccess(member, req, "trip-1")).rejects.toThrow(
        NotFoundException,
      );
    });

    it("summarises the roster without any user or share id", async () => {
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      sharing.checkAccess.mockResolvedValue({ read: true, write: false });
      users.findUsername.mockResolvedValue("owner");
      sharing.listMembersAsUser.mockResolvedValue([
        {
          shareId: "share-1",
          userId: "member-1",
          username: "member",
          write: false,
          owner: false,
        },
        {
          shareId: "share-2",
          userId: "member-2",
          username: "editor",
          write: true,
          owner: false,
        },
      ]);

      const result = await service.listAccessSummary(member, req, "trip-1");

      expect(result).toEqual({
        items: [
          { username: "owner", role: "owner", canEdit: true },
          { username: "member", role: "viewer", canEdit: false },
          { username: "editor", role: "editor", canEdit: true },
        ],
        nextCursor: null,
      });
      expect(JSON.stringify(result)).not.toMatch(/userId|shareId|-1"|-2"/);
    });

    it("is a 404 to summarise the roster for a non-member", async () => {
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      sharing.checkAccess.mockResolvedValue(null);

      await expect(
        service.listAccessSummary(member, req, "trip-1"),
      ).rejects.toThrow(NotFoundException);
    });

    it("lets the owner revoke a share belonging to the trip, and notifies the removed user", async () => {
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      sharing.getShare.mockResolvedValue({
        id: "share-1",
        resourceType: "trip",
        resourceId: "trip-1",
        granteeUserId: "member-1",
        granteeUsername: "member",
      });

      await service.revokeAccess("owner-1", req, "trip-1", "share-1");
      await flush();

      expect(sharing.revokeShare).toHaveBeenCalledWith(req, "share-1");
      expect(notifications.send.mock.calls[0]![0].recipientUserId).toBe(
        "member-1",
      );
    });

    it("denies revoking to a non-owner", async () => {
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      // A member: may see the trip, may not manage it.
      sharing.checkAccess.mockResolvedValue({ read: true, write: true });

      await expect(
        service.revokeAccess("member-1", req, "trip-1", "share-1"),
      ).rejects.toThrow(ForbiddenException);
      expect(sharing.revokeShare).not.toHaveBeenCalled();
    });

    it("404s when the share doesn't belong to this trip", async () => {
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      sharing.getShare.mockResolvedValue({
        id: "share-1",
        resourceType: "trip",
        resourceId: "some-other-trip",
        granteeUserId: "member-1",
        granteeUsername: "member",
      });

      await expect(
        service.revokeAccess("owner-1", req, "trip-1", "share-1"),
      ).rejects.toThrow(NotFoundException);
      expect(sharing.revokeShare).not.toHaveBeenCalled();
    });
  });
  describe("runoff", () => {
    const finalists = ["proposal-1", "proposal-2"];

    function runoffVote(overrides: Record<string, unknown> = {}) {
      return {
        id: "rv-1",
        tripId: "trip-1",
        proposalId: "proposal-1",
        userId: "member-1",
        username: "member",
        createdAt: new Date(),
        updatedAt: new Date(),
        ...overrides,
      };
    }

    /** A trip page mid-runoff: two finalists, one other proposal. */
    function mockRunoffTrip(
      tripOverrides: Record<string, unknown>,
      votes: ReturnType<typeof runoffVote>[],
    ) {
      prisma.trip.findUnique.mockResolvedValue(
        makeTrip({ status: "RUNOFF", ...tripOverrides }) as never,
      );
      sharing.checkAccess.mockResolvedValue({ read: true, write: true });
      prisma.proposal.findMany.mockResolvedValue([
        makeProposal({ id: "proposal-1", isFinalist: true }),
        makeProposal({ id: "proposal-2", isFinalist: true }),
        makeProposal({ id: "proposal-3" }),
      ] as never);
      prisma.runoffVote.findMany.mockResolvedValue(votes as never);
    }

    describe("startRunoff", () => {
      it("marks the finalists, freezes the trip and tells everyone", async () => {
        const published: TripEvent[] = [];
        live.subscribe("trip-1", (e) => published.push(e));
        prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
        prisma.proposal.count.mockResolvedValue(2);
        prisma.$transaction.mockResolvedValue([
          {},
          {},
          {},
          makeTrip({ status: "RUNOFF" }),
        ] as never);
        sharing.listMembersAsService.mockResolvedValue([
          {
            shareId: "share-1",
            userId: "member-1",
            username: "member",
            write: true,
            owner: false,
          },
        ]);

        const result = await service.startRunoff("owner-1", req, "trip-1", {
          proposalIds: finalists,
        });
        await flush();

        expect(result.status).toBe("RUNOFF");
        expect(prisma.proposal.updateMany).toHaveBeenCalledWith({
          where: { tripId: "trip-1", id: { in: finalists } },
          data: { isFinalist: true },
        });
        expect(prisma.trip.update).toHaveBeenCalledWith({
          where: { id: "trip-1" },
          data: { status: "RUNOFF" },
        });
        expect(published).toEqual([
          { type: "runoff.started", actorUserId: "owner-1" },
        ]);
        expect(notifications.send.mock.calls.map((c) => c[0])).toEqual([
          expect.objectContaining({
            recipientUserId: "member-1",
            contextKey: "vacations-runoff-started",
          }),
        ]);
      });

      it("is the owner's call", async () => {
        prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
        // A member: may see the trip, may not manage it.
        sharing.checkAccess.mockResolvedValue({ read: true, write: true });

        await expect(
          service.startRunoff("member-1", req, "trip-1", {
            proposalIds: finalists,
          }),
        ).rejects.toThrow(ForbiddenException);
      });

      it.each(["RUNOFF", "LOCKED"])(
        "needs a planning trip, not %s",
        async (status) => {
          prisma.trip.findUnique.mockResolvedValue(
            makeTrip({ status }) as never,
          );

          await expect(
            service.startRunoff("owner-1", req, "trip-1", {
              proposalIds: finalists,
            }),
          ).rejects.toThrow(ConflictException);
        },
      );

      it("rejects a finalist from another trip", async () => {
        prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
        prisma.proposal.count.mockResolvedValue(1);

        await expect(
          service.startRunoff("owner-1", req, "trip-1", {
            proposalIds: ["proposal-1", "elsewhere"],
          }),
        ).rejects.toThrow(BadRequestException);
        expect(prisma.$transaction).not.toHaveBeenCalled();
      });
    });

    describe("the freeze", () => {
      beforeEach(() => {
        prisma.trip.findUnique.mockResolvedValue(
          makeTrip({ status: "RUNOFF" }) as never,
        );
        prisma.proposal.findUnique.mockResolvedValue(makeProposal() as never);
      });

      it("rejects new proposals", async () => {
        await expect(
          service.createProposal(owner, req, "trip-1", { lat: 1, lng: 2 }),
        ).rejects.toThrow(ConflictException);
      });

      it("rejects up/down votes", async () => {
        await expect(
          service.castVote(owner, req, "trip-1", "proposal-1", { value: "up" }),
        ).rejects.toThrow(ConflictException);
      });

      it("rejects deleting a proposal, which could pull a finalist", async () => {
        await expect(
          service.deleteProposal(owner, req, "trip-1", "proposal-1"),
        ).rejects.toThrow(ConflictException);
      });
    });

    describe("castRunoffVote", () => {
      it("records one vote per member, keyed on the trip", async () => {
        const published: TripEvent[] = [];
        live.subscribe("trip-1", (e) => published.push(e));
        prisma.trip.findUnique.mockResolvedValue(
          makeTrip({ status: "RUNOFF" }) as never,
        );
        sharing.checkAccess.mockResolvedValue({ read: true, write: true });
        prisma.proposal.findUnique.mockResolvedValue(
          makeProposal({ id: "proposal-2", isFinalist: true }) as never,
        );

        await service.castRunoffVote(member, req, "trip-1", {
          proposalId: "proposal-2",
        });

        expect(prisma.runoffVote.upsert).toHaveBeenCalledWith({
          where: { tripId_userId: { tripId: "trip-1", userId: "member-1" } },
          create: {
            tripId: "trip-1",
            proposalId: "proposal-2",
            userId: "member-1",
            username: "member",
          },
          update: { proposalId: "proposal-2", username: "member" },
        });
        // Neither the pick nor the voter rides along to every other viewer.
        expect(published).toEqual([
          { type: "runoff.vote.changed", actorUserId: null },
        ]);
      });

      it("rejects a proposal that is not a finalist", async () => {
        prisma.trip.findUnique.mockResolvedValue(
          makeTrip({ status: "RUNOFF" }) as never,
        );
        sharing.checkAccess.mockResolvedValue({ read: true, write: true });
        prisma.proposal.findUnique.mockResolvedValue(makeProposal() as never);

        await expect(
          service.castRunoffVote(member, req, "trip-1", {
            proposalId: "proposal-1",
          }),
        ).rejects.toThrow(BadRequestException);
        expect(prisma.runoffVote.upsert).not.toHaveBeenCalled();
      });

      it("rejects a vote when no runoff is running", async () => {
        prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);

        await expect(
          service.castRunoffVote(owner, req, "trip-1", {
            proposalId: "proposal-1",
          }),
        ).rejects.toThrow(ConflictException);
      });

      it("rejects a read-only member", async () => {
        prisma.trip.findUnique.mockResolvedValue(
          makeTrip({ status: "RUNOFF" }) as never,
        );
        sharing.checkAccess.mockResolvedValue({ read: true, write: false });

        await expect(
          service.castRunoffVote(member, req, "trip-1", {
            proposalId: "proposal-1",
          }),
        ).rejects.toThrow(ForbiddenException);
      });

      it("lets a member take their vote back", async () => {
        prisma.trip.findUnique.mockResolvedValue(
          makeTrip({ status: "RUNOFF" }) as never,
        );
        sharing.checkAccess.mockResolvedValue({ read: true, write: true });
        const published: TripEvent[] = [];
        live.subscribe("trip-1", (e) => published.push(e));

        await service.removeRunoffVote(member, req, "trip-1");

        expect(prisma.runoffVote.deleteMany).toHaveBeenCalledWith({
          where: { tripId: "trip-1", userId: "member-1" },
        });
        expect(published).toEqual([
          { type: "runoff.vote.changed", actorUserId: null },
        ]);
      });
    });

    describe("lock and unlock", () => {
      it("only locks a finalist while a runoff is running", async () => {
        prisma.trip.findUnique.mockResolvedValue(
          makeTrip({ status: "RUNOFF" }) as never,
        );
        prisma.proposal.findUnique.mockResolvedValue(
          makeProposal({ id: "proposal-3" }) as never,
        );

        await expect(
          service.lock("owner-1", req, "trip-1", { proposalId: "proposal-3" }),
        ).rejects.toThrow(BadRequestException);
        expect(prisma.trip.update).not.toHaveBeenCalled();
      });

      it("locks a finalist and keeps the runoff for the record", async () => {
        prisma.trip.findUnique.mockResolvedValue(
          makeTrip({ status: "RUNOFF" }) as never,
        );
        prisma.proposal.findUnique.mockResolvedValue(
          makeProposal({ isFinalist: true }) as never,
        );
        prisma.trip.update.mockResolvedValue(
          makeTrip({
            status: "LOCKED",
            lockedProposalId: "proposal-1",
          }) as never,
        );

        await service.lock("owner-1", req, "trip-1", {
          proposalId: "proposal-1",
        });

        expect(prisma.trip.update).toHaveBeenCalledWith({
          where: { id: "trip-1" },
          data: { status: "LOCKED", lockedProposalId: "proposal-1" },
        });
        expect(prisma.runoffVote.deleteMany).not.toHaveBeenCalled();
      });

      it("clears the runoff when the trip is reopened", async () => {
        prisma.trip.findUnique.mockResolvedValue(
          makeTrip({ status: "LOCKED" }) as never,
        );
        prisma.$transaction.mockResolvedValue([{}, {}, makeTrip()] as never);

        await service.unlock("owner-1", req, "trip-1");

        expect(prisma.runoffVote.deleteMany).toHaveBeenCalledWith({
          where: { tripId: "trip-1" },
        });
        expect(prisma.proposal.updateMany).toHaveBeenCalledWith({
          where: { tripId: "trip-1", isFinalist: true },
          data: { isFinalist: false },
        });
      });
    });

    describe("cancelRunoff", () => {
      it("goes back to planning and forgets the votes", async () => {
        const published: TripEvent[] = [];
        live.subscribe("trip-1", (e) => published.push(e));
        prisma.trip.findUnique.mockResolvedValue(
          makeTrip({ status: "RUNOFF" }) as never,
        );
        prisma.$transaction.mockResolvedValue([] as never);

        await service.cancelRunoff("owner-1", req, "trip-1");

        expect(prisma.trip.update).toHaveBeenCalledWith({
          where: { id: "trip-1" },
          data: { status: "PLANNING" },
        });
        expect(prisma.runoffVote.deleteMany).toHaveBeenCalledWith({
          where: { tripId: "trip-1" },
        });
        expect(published).toEqual([
          { type: "runoff.cancelled", actorUserId: "owner-1" },
        ]);
      });

      it("needs a runoff to cancel", async () => {
        prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);

        await expect(
          service.cancelRunoff("owner-1", req, "trip-1"),
        ).rejects.toThrow(ConflictException);
      });
    });

    describe("get", () => {
      const votes = [
        runoffVote(),
        runoffVote({
          id: "rv-2",
          userId: "owner-1",
          username: "owner",
          proposalId: "proposal-2",
        }),
        runoffVote({
          id: "rv-3",
          userId: "member-2",
          username: "other",
          proposalId: "proposal-2",
        }),
      ];

      it("hides the tally from members while the vote is open", async () => {
        mockRunoffTrip({}, votes);

        const { runoff } = await service.get(member, req, "trip-1");

        expect(runoff).toEqual({
          finalistIds: finalists,
          votesCast: 3,
          myVote: "proposal-1",
          tallies: null,
          voters: [
            { userId: "member-1", username: "member" },
            { userId: "owner-1", username: "owner" },
            { userId: "member-2", username: "other" },
          ],
        });
      });

      it("shows the owner the tally so they know when to lock", async () => {
        mockRunoffTrip({}, votes);

        const { runoff } = await service.get(owner, req, "trip-1");

        expect(runoff?.tallies).toEqual({ "proposal-1": 1, "proposal-2": 2 });
        expect(runoff?.myVote).toBe("proposal-2");
        expect(runoff).not.toHaveProperty("results");
      });

      it("reveals the result to everyone once locked", async () => {
        mockRunoffTrip(
          { status: "LOCKED", lockedProposalId: "proposal-2" },
          votes,
        );

        const { runoff } = await service.get(member, req, "trip-1");

        expect(runoff?.tallies).toEqual({ "proposal-1": 1, "proposal-2": 2 });
        expect(runoff?.results).toContainEqual({
          userId: "member-2",
          username: "other",
          proposalId: "proposal-2",
        });
      });

      it("keeps who voted private under anonymousVoting", async () => {
        mockRunoffTrip({ status: "LOCKED", anonymousVoting: true }, votes);

        const { runoff } = await service.get(member, req, "trip-1");

        expect(runoff?.tallies).not.toBeNull();
        expect(runoff).not.toHaveProperty("voters");
        expect(runoff).not.toHaveProperty("results");
      });

      it("has no runoff block, and no extra query, without finalists", async () => {
        prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
        prisma.proposal.findMany.mockResolvedValue([makeProposal()] as never);

        const { runoff } = await service.get(owner, req, "trip-1");

        expect(runoff).toBeNull();
        expect(prisma.runoffVote.findMany).not.toHaveBeenCalled();
      });
    });
  });

  describe("live events", () => {
    let published: TripEvent[];

    beforeEach(() => {
      published = [];
      live.subscribe("trip-1", (event) => published.push(event));
    });

    it("publishes a proposal to everyone with the trip open", async () => {
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      prisma.proposal.count.mockResolvedValue(0);
      prisma.proposal.create.mockResolvedValue(makeProposal() as never);

      await service.createProposal(owner, req, "trip-1", { lat: 1, lng: 2 });

      expect(published).toEqual([
        {
          type: "proposal.created",
          actorUserId: "owner-1",
          proposalId: "proposal-1",
        },
      ]);
    });

    it("publishes a vote change without the voter (anonymous voting)", async () => {
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      prisma.proposal.findUnique.mockResolvedValue(makeProposal() as never);
      prisma.vote.upsert.mockResolvedValue({} as never);

      await service.castVote(owner, req, "trip-1", "proposal-1", {
        value: "up",
      });

      expect(published).toEqual([
        {
          type: "vote.changed",
          actorUserId: null,
          proposalId: "proposal-1",
        },
      ]);
    });

    it("publishes a removed vote without the voter (anonymous voting)", async () => {
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      prisma.proposal.findUnique.mockResolvedValue(makeProposal() as never);
      prisma.vote.deleteMany.mockResolvedValue({ count: 1 });

      await service.removeVote(owner, req, "trip-1", "proposal-1");

      expect(published).toEqual([
        { type: "vote.changed", actorUserId: null, proposalId: "proposal-1" },
      ]);
    });

    it("publishes the lock so nobody keeps voting on a decided trip", async () => {
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      prisma.proposal.findUnique.mockResolvedValue(makeProposal() as never);
      prisma.trip.update.mockResolvedValue(
        makeTrip({ status: "LOCKED", lockedProposalId: "proposal-1" }) as never,
      );

      await service.lock("owner-1", req, "trip-1", {
        proposalId: "proposal-1",
      });

      expect(published).toEqual([
        {
          type: "trip.locked",
          actorUserId: "owner-1",
          proposalId: "proposal-1",
        },
      ]);
    });

    it("publishes a finished unfurl, which no request is waiting on", async () => {
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      prisma.proposal.findUnique.mockResolvedValue(makeProposal() as never);
      prisma.comment.create.mockResolvedValue(
        makeComment({
          links: [{ id: "link-1", url: "https://example.com/x" }],
        }) as never,
      );

      await service.addComment(owner, req, "trip-1", "proposal-1", {
        body: "look at https://example.com/x",
      });
      // The service hands the unfurl a settle hook rather than awaiting it.
      const settle = linkPreviews.resolveInBackground.mock.calls[0]?.[2];
      settle?.();

      expect(published.map((e) => e.type)).toEqual([
        "comment.added",
        "comment.link.resolved",
      ]);
    });

    it("still completes the mutation when a subscriber throws", async () => {
      // Every emit sits after the write it describes — a broken client socket
      // must not turn a stored vote into a 500.
      live.subscribe("trip-1", () => {
        throw new Error("socket gone");
      });
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      prisma.proposal.findUnique.mockResolvedValue(makeProposal() as never);
      prisma.vote.upsert.mockResolvedValue({} as never);

      await expect(
        service.castVote(owner, req, "trip-1", "proposal-1", { value: "up" }),
      ).resolves.toBeUndefined();
    });
  });
});
