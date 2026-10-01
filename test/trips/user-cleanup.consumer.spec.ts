import { mockDeep, type DeepMockProxy } from "jest-mock-extended";
import type {
  ConsumerDefinition,
  MessageConsumers,
  ReceivedMessage,
} from "@janikgeist/nexus-messaging";
import { PoisonMessageError } from "@janikgeist/nexus-messaging";
import type { PrismaService } from "../../src/prisma/prisma.service";
import type { TripEventBus } from "../../src/live/trip-events";
import {
  DELETED_USER_ID,
  UserCleanupConsumer,
  toUserDeleted,
  type UserDeleted,
} from "../../src/trips/user-cleanup.consumer";

describe("UserCleanupConsumer", () => {
  let prisma: DeepMockProxy<PrismaService>;
  let live: { emit: jest.Mock };
  let definition: ConsumerDefinition<UserDeleted>;

  beforeEach(async () => {
    prisma = mockDeep<PrismaService>();
    prisma.$transaction.mockImplementation(((fn: (tx: unknown) => unknown) =>
      fn(prisma)) as never);
    prisma.trip.findMany.mockResolvedValue([
      { id: "trip-1" },
      { id: "trip-2" },
    ] as never);
    prisma.trip.deleteMany.mockResolvedValue({ count: 2 });
    prisma.vote.deleteMany.mockResolvedValue({ count: 3 });
    prisma.runoffVote.deleteMany.mockResolvedValue({ count: 1 });
    prisma.proposal.updateMany.mockResolvedValue({ count: 2 });
    prisma.comment.updateMany.mockResolvedValue({ count: 4 });
    live = { emit: jest.fn() };
    const consumers = {
      register: jest.fn(async (d: ConsumerDefinition<UserDeleted>) => {
        definition = d;
      }),
    } as unknown as MessageConsumers;
    await new UserCleanupConsumer(
      consumers,
      prisma as unknown as PrismaService,
      live as unknown as TripEventBus,
    ).onModuleInit();
    await definition.handle({
      data: { userId: "sub-1" },
    } as ReceivedMessage<UserDeleted>);
  });

  it("consumes user.user.deleted on vacations.user-cleanup", () => {
    expect(definition.purpose).toBe("user-cleanup");
    expect(definition.bindings).toEqual([
      { exchange: "nexus.events", routingKey: "user.user.deleted" },
    ]);
  });

  it("deletes the trips they own and tells open viewers", () => {
    expect(prisma.trip.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ["trip-1", "trip-2"] } },
    });
    expect(live.emit).toHaveBeenCalledWith("trip-1", {
      type: "trip.deleted",
      actorUserId: DELETED_USER_ID,
    });
    expect(live.emit).toHaveBeenCalledTimes(2);
  });

  it("removes their votes", () => {
    expect(prisma.vote.deleteMany).toHaveBeenCalledWith({
      where: { userId: "sub-1" },
    });
    expect(prisma.runoffVote.deleteMany).toHaveBeenCalledWith({
      where: { userId: "sub-1" },
    });
  });

  it("anonymises their proposals and comments in other trips", () => {
    expect(prisma.proposal.updateMany).toHaveBeenCalledWith({
      where: { createdBy: "sub-1" },
      data: { createdBy: DELETED_USER_ID },
    });
    expect(prisma.comment.updateMany).toHaveBeenCalledWith({
      where: { userId: "sub-1" },
      data: { userId: DELETED_USER_ID, username: "Deleted user" },
    });
  });

  it("parks an event without a userId, or for the stand-in itself", () => {
    expect(() => toUserDeleted({})).toThrow(PoisonMessageError);
    expect(() => toUserDeleted({ userId: DELETED_USER_ID })).toThrow(
      PoisonMessageError,
    );
  });
});
