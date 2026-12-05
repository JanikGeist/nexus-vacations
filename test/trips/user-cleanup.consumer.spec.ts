import { mockDeep, type DeepMockProxy } from "jest-mock-extended";
import type {
  ConsumerDefinition,
  MessageConsumers,
  ReceivedMessage,
} from "@nexusofconstructs/messaging";
import { PoisonMessageError } from "@nexusofconstructs/messaging";
import type { Prisma } from "@prisma/client";
import type { TripEventBus } from "../../src/live/trip-events";
import {
  DELETED_USER_ID,
  UserCleanupConsumer,
  toUserDeleted,
  type UserDeleted,
} from "../../src/trips/user-cleanup.consumer";

describe("UserCleanupConsumer", () => {
  let tx: DeepMockProxy<Prisma.TransactionClient>;
  let live: { emit: jest.Mock };
  let definition: ConsumerDefinition<UserDeleted, Prisma.TransactionClient>;
  let afterCommit: Array<() => void | Promise<void>>;

  beforeEach(async () => {
    tx = mockDeep<Prisma.TransactionClient>();
    tx.trip.findMany.mockResolvedValue([
      { id: "trip-1" },
      { id: "trip-2" },
    ] as never);
    tx.trip.deleteMany.mockResolvedValue({ count: 2 });
    tx.vote.deleteMany.mockResolvedValue({ count: 3 });
    tx.runoffVote.deleteMany.mockResolvedValue({ count: 1 });
    tx.proposal.updateMany.mockResolvedValue({ count: 2 });
    tx.comment.updateMany.mockResolvedValue({ count: 4 });
    live = { emit: jest.fn() };
    const consumers = {
      register: jest.fn(
        async (
          d: ConsumerDefinition<UserDeleted, Prisma.TransactionClient>,
        ) => {
          definition = d;
        },
      ),
    } as unknown as MessageConsumers;
    await new UserCleanupConsumer(
      consumers,
      live as unknown as TripEventBus,
    ).onModuleInit();
    afterCommit = [];
    await definition.handle({
      data: { userId: "sub-1" },
      tx: tx as Prisma.TransactionClient,
      afterCommit: (fn) => {
        afterCommit.push(fn);
      },
    } as ReceivedMessage<UserDeleted, Prisma.TransactionClient>);
  });

  it("consumes user.user.deleted on vacations.user-cleanup", () => {
    expect(definition.purpose).toBe("user-cleanup");
    expect(definition.bindings).toEqual([
      { exchange: "nexus.events", routingKey: "user.user.deleted" },
    ]);
  });

  it("deletes the trips they own and tells open viewers", () => {
    expect(tx.trip.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ["trip-1", "trip-2"] } },
    });
    // Only once the message's transaction has committed.
    expect(live.emit).not.toHaveBeenCalled();
    for (const fn of afterCommit) void fn();
    expect(live.emit).toHaveBeenCalledWith("trip-1", {
      type: "trip.deleted",
      actorUserId: DELETED_USER_ID,
    });
    expect(live.emit).toHaveBeenCalledTimes(2);
  });

  it("removes their votes", () => {
    expect(tx.vote.deleteMany).toHaveBeenCalledWith({
      where: { userId: "sub-1" },
    });
    expect(tx.runoffVote.deleteMany).toHaveBeenCalledWith({
      where: { userId: "sub-1" },
    });
  });

  it("anonymises their proposals and comments in other trips", () => {
    expect(tx.proposal.updateMany).toHaveBeenCalledWith({
      where: { createdBy: "sub-1" },
      data: { createdBy: DELETED_USER_ID },
    });
    expect(tx.comment.updateMany).toHaveBeenCalledWith({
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
