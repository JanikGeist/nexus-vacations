import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from "@nestjs/common";
import { mockDeep, type DeepMockProxy } from "jest-mock-extended";
import type { Request } from "express";
import { TripsService } from "../../src/trips/trips.service";
import { PrismaService } from "../../src/prisma/prisma.service";
import { SharingClient } from "../../src/sharing/sharing.client";
import { FlightTimeEstimator } from "../../src/flight-time/flight-time-estimator";
import type { Identity } from "../../src/authz/identity";

const FLIGHT_ESTIMATE = {
  minutes: 180,
  distanceKm: 1200,
  origin: { code: "HAM", name: "Hamburg Airport", lat: 53.6304, lng: 9.9882 },
  method: "distance-estimate",
  estimated: true,
  note: "Estimated straight-line flight time from Hamburg Airport (HAM) — not a real scheduled flight.",
};

const req = { headers: {} } as unknown as Request;

function makeTrip(overrides: Record<string, unknown> = {}) {
  return {
    id: "trip-1",
    name: "Summer trip",
    createdBy: "owner-1",
    maxProposalsPerUser: null,
    anonymousVoting: false,
    status: "PLANNING",
    lockedProposalId: null,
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
    ...overrides,
  };
}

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
  let flightTime: DeepMockProxy<FlightTimeEstimator>;

  beforeEach(() => {
    prisma = mockDeep<PrismaService>();
    sharing = mockDeep<SharingClient>();
    flightTime = mockDeep<FlightTimeEstimator>();
    flightTime.estimate.mockResolvedValue(FLIGHT_ESTIMATE);
    service = new TripsService(prisma, sharing, flightTime);
  });

  describe("createProposal", () => {
    it("skips nexus-sharing entirely for the trip owner", async () => {
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      prisma.proposal.count.mockResolvedValue(0);
      prisma.proposal.create.mockResolvedValue(makeProposal() as never);

      await service.createProposal(owner, req, "trip-1", { lat: 1, lng: 2 });

      expect(sharing.checkAccess).not.toHaveBeenCalled();
    });

    it("denies a member with no active share", async () => {
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      sharing.checkAccess.mockResolvedValue(null);

      await expect(
        service.createProposal(member, req, "trip-1", { lat: 1, lng: 2 }),
      ).rejects.toThrow(ForbiddenException);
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

  describe("get — flight time and comment count", () => {
    it("attaches the flight-time estimate and comment count per proposal", async () => {
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      prisma.proposal.findMany.mockResolvedValue([
        makeProposal({ lat: 41.9, lng: 12.5, _count: { comments: 3 } }),
      ] as never);

      const result = await service.get(owner, req, "trip-1");

      expect(flightTime.estimate).toHaveBeenCalledWith(41.9, 12.5);
      expect(result.proposals[0]?.flightTimeFromGermany).toEqual(
        FLIGHT_ESTIMATE,
      );
      expect(result.proposals[0]?.commentCount).toBe(3);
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

      expect(prisma.comment.create).toHaveBeenCalledWith({
        data: {
          proposalId: "proposal-1",
          userId: "member-1",
          username: "member",
          body: "Looks great!",
        },
      });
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

    it("denies commenting to a non-member", async () => {
      prisma.trip.findUnique.mockResolvedValue(makeTrip() as never);
      sharing.checkAccess.mockResolvedValue(null);

      await expect(
        service.addComment(member, req, "trip-1", "proposal-1", {
          body: "Hi",
        }),
      ).rejects.toThrow(ForbiddenException);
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
});
