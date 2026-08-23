import { Injectable, Logger } from "@nestjs/common";
import { Readable } from "stream";
import type { ReadableStream as WebReadableStream } from "stream/web";
import * as jwt from "jsonwebtoken";

const FILES_URL = process.env["FILES_URL"] ?? "http://nexus-files:3000";
const INTERNAL_JWT_SECRET = process.env["INTERNAL_JWT_SECRET"] ?? "";
const INTERNAL_JWT_ISSUER =
  process.env["INTERNAL_JWT_ISSUER"] ?? "http://auth.localhost";
const REQUEST_TIMEOUT_MS = Number.parseInt(
  process.env["FILES_TIMEOUT_MS"] ?? "10000",
  10,
);

/** What this service needs to know about a file before accepting it. */
export interface FileDescription {
  ownerUserId: string;
  filename: string;
  contentType: string;
}

/** A file's bytes, ready to be piped to the requesting member. */
export interface FileStream {
  body: Readable;
  contentType: string;
  /** Null when nexus-files did not report a length (chunked response). */
  contentLength: number | null;
}

/**
 * Client for nexus-files, used only by comment attachments.
 *
 * The upload half of that flow does not pass through here: the browser posts
 * the image straight to nexus-files in the member's own session (as the plant
 * photo uploader does) and sends this service the resulting id. What this
 * client provides is the two things that cannot be done from the browser —
 * proving the id really belongs to the member offering it, and reading the
 * bytes back on behalf of *other* trip members, who do not own the file and so
 * cannot fetch it themselves.
 *
 * nexus-vacations must appear in nexus-files' ALLOWED_CALLERS; when it does
 * not, the delegation token is rejected and every call here fails.
 */
@Injectable()
export class FilesClient {
  private readonly logger = new Logger(FilesClient.name);

  /**
   * Returns the file's owner and media type, or null when it does not exist.
   *
   * Null is not an error here — a member can offer an id for a file that was
   * deleted between upload and posting, and that is a bad request, not a fault.
   */
  async describe(fileId: string): Promise<FileDescription | null> {
    let res: Response;
    try {
      res = await fetch(`${FILES_URL}/internal/files/${fileId}`, {
        headers: { authorization: `Bearer ${this.token()}` },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (err) {
      throw new Error(`nexus-files is unreachable: ${String(err)}`);
    }

    if (res.status === 404) return null;
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(
        `nexus-files responded ${res.status}: ${text.slice(0, 200)}`,
      );
    }

    const body = (await res.json()) as Partial<FileDescription>;
    if (!body.ownerUserId) {
      throw new Error("nexus-files returned a file without an owner");
    }

    return {
      ownerUserId: body.ownerUserId,
      filename: body.filename ?? fileId,
      // An older nexus-files does not report the media type. Treating that as
      // unknown keeps the image-only check honest — it rejects rather than
      // waves the file through.
      contentType: body.contentType ?? "application/octet-stream",
    };
  }

  /**
   * Opens the file's bytes for streaming, or returns null when they are gone.
   *
   * A member can delete an image from their own drive long after posting it;
   * the thread it was posted in must survive that, so a missing file is a
   * normal outcome rather than a failure to log loudly.
   */
  async stream(fileId: string): Promise<FileStream | null> {
    let res: Response;
    try {
      res = await fetch(`${FILES_URL}/internal/files/${fileId}/stream`, {
        headers: { authorization: `Bearer ${this.token()}` },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (err) {
      this.logger.warn(`Could not stream file ${fileId}: ${String(err)}`);
      return null;
    }

    if (!res.ok || !res.body) {
      if (res.status !== 404) {
        this.logger.warn(`nexus-files responded ${res.status} for ${fileId}`);
      }
      return null;
    }

    const length = Number.parseInt(res.headers.get("content-length") ?? "", 10);

    return {
      // fetch() hands back a web stream typed against the DOM lib; Node's own
      // stream/web is what Readable.fromWeb accepts. Same object, two
      // declarations — reconciled here so callers only deal with a Readable.
      body: Readable.fromWeb(res.body as WebReadableStream<Uint8Array>),
      contentType:
        res.headers.get("content-type") ?? "application/octet-stream",
      contentLength: Number.isNaN(length) ? null : length,
    };
  }

  private token(): string {
    return jwt.sign({ caller: "nexus-vacations" }, INTERNAL_JWT_SECRET, {
      algorithm: "HS256",
      issuer: INTERNAL_JWT_ISSUER,
      expiresIn: 60,
    });
  }
}
