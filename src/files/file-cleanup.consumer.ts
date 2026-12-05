import { Injectable, Logger, OnModuleInit } from "@nestjs/common";
import {
  EVENTS_EXCHANGE,
  MessageConsumers,
  PoisonMessageError,
} from "@nexusofconstructs/messaging";
import type { Prisma } from "@prisma/client";

/** Published by nexus-files once a file's bytes are gone for good. */
export const FILE_DELETED = "files.file.deleted";

export interface FileDeleted {
  fileId: string;
  ownerUserId: string;
}

/**
 * Removes comment attachments whose image nexus-files has deleted, so a trip
 * thread never shows a broken image. A comment that was nothing but those
 * images (no text, no link cards left) goes with them.
 */
@Injectable()
export class FileCleanupConsumer implements OnModuleInit {
  private readonly logger = new Logger(FileCleanupConsumer.name);

  constructor(private readonly consumers: MessageConsumers) {}

  async onModuleInit(): Promise<void> {
    await this.consumers.register<FileDeleted, Prisma.TransactionClient>({
      purpose: "file-cleanup",
      bindings: [{ exchange: EVENTS_EXCHANGE, routingKey: FILE_DELETED }],
      validate: toFileDeleted,
      handle: async ({ data, tx }) => {
        const { attachments, comments } = await this.removeFile(
          tx,
          data.fileId,
        );
        if (attachments > 0) {
          this.logger.log(
            `file ${data.fileId} deleted: removed ${attachments} attachment(s), ${comments} empty comment(s)`,
          );
        }
      },
    });
  }

  /**
   * Runs in the message's transaction, so its writes and the
   * processed-message record commit together.
   */
  async removeFile(
    tx: Prisma.TransactionClient,
    fileId: string,
  ): Promise<{ attachments: number; comments: number }> {
    const affected = await tx.commentAttachment.findMany({
      where: { fileId },
      select: { commentId: true },
    });
    if (affected.length === 0) return { attachments: 0, comments: 0 };

    const { count } = await tx.commentAttachment.deleteMany({
      where: { fileId },
    });
    const { count: comments } = await tx.comment.deleteMany({
      where: {
        id: { in: [...new Set(affected.map((a) => a.commentId))] },
        body: "",
        attachments: { none: {} },
        links: { none: {} },
      },
    });
    return { attachments: count, comments };
  }
}

export function toFileDeleted(data: unknown): FileDeleted {
  const d = (data ?? {}) as Record<string, unknown>;
  if (typeof d["fileId"] !== "string" || d["fileId"] === "") {
    throw new PoisonMessageError("files.file.deleted without a fileId");
  }
  return {
    fileId: d["fileId"],
    ownerUserId: typeof d["ownerUserId"] === "string" ? d["ownerUserId"] : "",
  };
}
