import { mockDeep, type DeepMockProxy } from "jest-mock-extended";
import type {
  ConsumerDefinition,
  MessageConsumers,
  ReceivedMessage,
} from "@janikgeist/nexus-messaging";
import { PoisonMessageError } from "@janikgeist/nexus-messaging";
import {
  FileCleanupConsumer,
  toFileDeleted,
  type FileDeleted,
} from "../../src/files/file-cleanup.consumer";
import type { PrismaService } from "../../src/prisma/prisma.service";

describe("FileCleanupConsumer", () => {
  let prisma: DeepMockProxy<PrismaService>;
  let definition: ConsumerDefinition<FileDeleted>;
  let consumer: FileCleanupConsumer;

  beforeEach(async () => {
    prisma = mockDeep<PrismaService>();
    prisma.$transaction.mockImplementation(((fn: (tx: unknown) => unknown) =>
      fn(prisma)) as never);
    const consumers = {
      register: jest.fn(async (d: ConsumerDefinition<FileDeleted>) => {
        definition = d;
      }),
    } as unknown as MessageConsumers;
    consumer = new FileCleanupConsumer(
      consumers,
      prisma as unknown as PrismaService,
    );
    await consumer.onModuleInit();
  });

  it("consumes files.file.deleted on vacations.file-cleanup", () => {
    expect(definition.purpose).toBe("file-cleanup");
    expect(definition.bindings).toEqual([
      { exchange: "nexus.events", routingKey: "files.file.deleted" },
    ]);
  });

  it("removes the attachments and any comment left empty", async () => {
    prisma.commentAttachment.findMany.mockResolvedValue([
      { commentId: "c1" },
      { commentId: "c1" },
      { commentId: "c2" },
    ] as never);
    prisma.commentAttachment.deleteMany.mockResolvedValue({ count: 3 });
    prisma.comment.deleteMany.mockResolvedValue({ count: 1 });

    await definition.handle({
      data: { fileId: "file-1", ownerUserId: "o" },
    } as ReceivedMessage<FileDeleted>);

    expect(prisma.commentAttachment.deleteMany).toHaveBeenCalledWith({
      where: { fileId: "file-1" },
    });
    // Only comments that are now empty: no text, no attachments, no link cards.
    expect(prisma.comment.deleteMany).toHaveBeenCalledWith({
      where: {
        id: { in: ["c1", "c2"] },
        body: "",
        attachments: { none: {} },
        links: { none: {} },
      },
    });
  });

  it("does nothing for a file no comment uses", async () => {
    prisma.commentAttachment.findMany.mockResolvedValue([]);

    await expect(consumer.removeFile("other")).resolves.toEqual({
      attachments: 0,
      comments: 0,
    });
    expect(prisma.commentAttachment.deleteMany).not.toHaveBeenCalled();
    expect(prisma.comment.deleteMany).not.toHaveBeenCalled();
  });

  it("parks an event without a fileId", () => {
    expect(() => toFileDeleted({ ownerUserId: "o" })).toThrow(
      PoisonMessageError,
    );
  });
});
