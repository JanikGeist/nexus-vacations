import { ConflictException, ForbiddenException } from "@nestjs/common";
import { mockDeep, type DeepMockProxy } from "jest-mock-extended";
import type { Request } from "express";
import { TripsService } from "../../src/trips/trips.service";
import { PrismaService } from "../../src/prisma/prisma.service";
import { SharingClient } from "../../src/sharing/sharing.client";
import type { Identity } from "../../src/authz/identity";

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

  beforeEach(() => {
    prisma = mockDeep<PrismaService>();
    sharing = mockDeep<SharingClient>();
    service = new TripsService(prisma, sharing);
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
});
