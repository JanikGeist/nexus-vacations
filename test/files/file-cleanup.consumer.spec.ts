import { mockDeep, type DeepMockProxy } from "jest-mock-extended";
import type {
  ConsumerDefinition,
  MessageConsumers,
  ReceivedMessage,
} from "@nexusofconstructs/messaging";
import { PoisonMessageError } from "@nexusofconstructs/messaging";
import {
  FileCleanupConsumer,
  toFileDeleted,
  type FileDeleted,
} from "../../src/files/file-cleanup.consumer";
import type { Prisma } from "@prisma/client";

describe("FileCleanupConsumer", () => {
  let tx: DeepMockProxy<Prisma.TransactionClient>;
  let definition: ConsumerDefinition<FileDeleted, Prisma.TransactionClient>;
  let consumer: FileCleanupConsumer;

  beforeEach(async () => {
    tx = mockDeep<Prisma.TransactionClient>();
    const consumers = {
      register: jest.fn(
        async (
          d: ConsumerDefinition<FileDeleted, Prisma.TransactionClient>,
        ) => {
          definition = d;
        },
      ),
    } as unknown as MessageConsumers;
    consumer = new FileCleanupConsumer(consumers);
    await consumer.onModuleInit();
  });

  it("consumes files.file.deleted on vacations.file-cleanup", () => {
    expect(definition.purpose).toBe("file-cleanup");
    expect(definition.bindings).toEqual([
      { exchange: "nexus.events", routingKey: "files.file.deleted" },
    ]);
  });

  it("removes the attachments and any comment left empty", async () => {
    tx.commentAttachment.findMany.mockResolvedValue([
      { commentId: "c1" },
      { commentId: "c1" },
      { commentId: "c2" },
    ] as never);
    tx.commentAttachment.deleteMany.mockResolvedValue({ count: 3 });
    tx.comment.deleteMany.mockResolvedValue({ count: 1 });

    await definition.handle({
      data: { fileId: "file-1", ownerUserId: "o" },
      tx: tx as Prisma.TransactionClient,
    } as ReceivedMessage<FileDeleted, Prisma.TransactionClient>);

    expect(tx.commentAttachment.deleteMany).toHaveBeenCalledWith({
      where: { fileId: "file-1" },
    });
    // Only comments that are now empty: no text, no attachments, no link cards.
    expect(tx.comment.deleteMany).toHaveBeenCalledWith({
      where: {
        id: { in: ["c1", "c2"] },
        body: "",
        attachments: { none: {} },
        links: { none: {} },
      },
    });
  });

  it("does nothing for a file no comment uses", async () => {
    tx.commentAttachment.findMany.mockResolvedValue([]);

    await expect(consumer.removeFile(tx, "other")).resolves.toEqual({
      attachments: 0,
      comments: 0,
    });
    expect(tx.commentAttachment.deleteMany).not.toHaveBeenCalled();
    expect(tx.comment.deleteMany).not.toHaveBeenCalled();
  });

  it("parks an event without a fileId", () => {
    expect(() => toFileDeleted({ ownerUserId: "o" })).toThrow(
      PoisonMessageError,
    );
  });
});
