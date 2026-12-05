import { randomUUID } from "node:crypto";
import { Readable } from "stream";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import type { Request } from "express";
import { OIDC_CONFIG, type IdentifiedRequest } from "@nexusofconstructs/authz";
import { createTestOidc } from "@nexusofconstructs/authz/testing";
import { AmqpConnection } from "@nexusofconstructs/messaging";
import {
  createTestBroker,
  createTestDatabase,
  type TestBroker,
} from "@nexusofconstructs/testing";
import { AppModule } from "../../src/app.module";
import { configureApp } from "../../src/app.setup";
import {
  FilesClient,
  type FileDescription,
} from "../../src/files/files.client";
import { GeocodingClient } from "../../src/geocoding/geocoding.client";
import { LinkPreviewService } from "../../src/link-preview/link-preview.service";
import { PrismaService } from "../../src/prisma/prisma.service";
import { RealtimeClient } from "../../src/realtime/realtime.client";
import {
  SharingClient,
  type SharePermissions,
  type ShareSummary,
  type TripMember,
} from "../../src/sharing/sharing.client";
import { UserClient } from "../../src/user/user.client";

/** Plans the trip. */
export const ALICE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
/** Has nothing to do with it. */
export const BOB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
/** On Alice's trip with read access only. */
export const CAROL = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

const USERNAMES: Record<string, string> = {
  [ALICE]: "alice",
  [BOB]: "bob",
  [CAROL]: "carol",
};

const caller = (req: Request) =>
  (req as Request & IdentifiedRequest).identity.userId;

/**
 * nexus-sharing's stand-in for trips, with its rules: a share makes someone a
 * member, and only the trip's owner of record may read or revoke a share.
 */
export class FakeTripSharing implements Pick<
  SharingClient,
  | "checkAccess"
  | "listGrantedTripIds"
  | "listMembersAsUser"
  | "listMembersAsService"
  | "getShare"
  | "revokeShare"
  | "revokeAllForTrip"
  | "setResourceOwner"
  | "clearResourceOwner"
> {
  readonly owners = new Map<string, string>();
  readonly shares = new Map<
    string,
    { tripId: string; userId: string; write: boolean }
  >();

  /** What Alice does in the app: share her trip with someone. */
  share(tripId: string, userId: string, write = false): string {
    const id = randomUUID();
    this.shares.set(id, { tripId, userId, write });
    return id;
  }

  private memberShare(tripId: string, userId: string) {
    return [...this.shares.values()].find(
      (s) => s.tripId === tripId && s.userId === userId,
    );
  }

  checkAccess(req: Request, tripId: string): Promise<SharePermissions | null> {
    const share = this.memberShare(tripId, caller(req));
    return Promise.resolve(share ? { read: true, write: share.write } : null);
  }

  listGrantedTripIds(req: Request): Promise<string[]> {
    const userId = caller(req);
    return Promise.resolve(
      [...this.shares.values()]
        .filter((s) => s.userId === userId)
        .map((s) => s.tripId),
    );
  }

  listMembersAsService(tripId: string): Promise<TripMember[]> {
    return Promise.resolve(
      [...this.shares.entries()]
        .filter(([, s]) => s.tripId === tripId)
        .map(([shareId, s]) => ({
          shareId,
          userId: s.userId,
          username: USERNAMES[s.userId] ?? "",
          write: s.write,
          owner: false,
        })),
    );
  }

  listMembersAsUser(req: Request, tripId: string): Promise<TripMember[]> {
    const userId = caller(req);
    if (
      this.owners.get(tripId) !== userId &&
      !this.memberShare(tripId, userId)
    ) {
      return Promise.reject(new Error("nexus-sharing responded 404"));
    }
    return this.listMembersAsService(tripId);
  }

  getShare(req: Request, shareId: string): Promise<ShareSummary | null> {
    const share = this.shares.get(shareId);
    if (!share || this.owners.get(share.tripId) !== caller(req))
      return Promise.resolve(null);
    return Promise.resolve({
      id: shareId,
      resourceType: "trip",
      resourceId: share.tripId,
      granteeUserId: share.userId,
      granteeUsername: USERNAMES[share.userId] ?? "",
    });
  }

  revokeShare(req: Request, shareId: string): Promise<void> {
    const share = this.shares.get(shareId);
    if (!share || this.owners.get(share.tripId) !== caller(req)) {
      return Promise.reject(new Error("nexus-sharing responded 404"));
    }
    this.shares.delete(shareId);
    return Promise.resolve();
  }

  revokeAllForTrip(tripId: string): Promise<void> {
    for (const [id, share] of this.shares) {
      if (share.tripId === tripId) this.shares.delete(id);
    }
    return Promise.resolve();
  }

  setResourceOwner(tripId: string, ownerUserId: string): Promise<void> {
    this.owners.set(tripId, ownerUserId);
    return Promise.resolve();
  }

  clearResourceOwner(tripId: string): Promise<void> {
    this.owners.delete(tripId);
    return Promise.resolve();
  }
}

export interface IntegrationApp {
  app: INestApplication;
  prisma: PrismaService;
  broker: TestBroker;
  sharing: FakeTripSharing;
  /** nexus-files' side: register a photo before a comment attaches it. */
  files: Map<string, FileDescription>;
  /** Signed identity headers of a browser session, verified for real. */
  as(userId: string): Record<string, string>;
  close(): Promise<void>;
}

/**
 * The real app on its own migrated MySQL database and broker vhost. Stand-ins
 * for what lives elsewhere: the OIDC issuer (a local test issuer the guards
 * verify against), nexus-sharing (membership, see FakeTripSharing),
 * nexus-files, nexus-realtime, nexus-user, the geocoder and link previews.
 */
export async function startApp(): Promise<IntegrationApp> {
  process.env["DATABASE_URL"] = await createTestDatabase();
  const broker = await createTestBroker();
  process.env["AMQP_URL"] = await broker.urlFor("vacations");
  // No outbound previews from a test run.
  process.env["LINK_PREVIEW_ENABLED"] = "false";

  const oidc = await createTestOidc();
  const headers = new Map<string, Record<string, string>>();
  for (const [userId, username] of Object.entries(USERNAMES)) {
    headers.set(
      userId,
      await oidc.headers({
        userId,
        email: `${username}@example.com`,
        username,
        roles: ["ROLE_USER"],
      }),
    );
  }

  const sharing = new FakeTripSharing();
  const files = new Map<string, FileDescription>();
  const filesClient: Pick<FilesClient, "describe" | "stream"> = {
    describe: (fileId) => Promise.resolve(files.get(fileId) ?? null),
    stream: (fileId) => {
      const file = files.get(fileId);
      return Promise.resolve(
        file
          ? {
              body: Readable.from(Buffer.from("photo")),
              contentType: file.contentType,
              contentLength: 5,
            }
          : null,
      );
    },
  };
  const realtime: Pick<RealtimeClient, "openRoom" | "deleteRoom"> = {
    openRoom: (room) =>
      Promise.resolve({ id: randomUUID(), title: room.title }),
    deleteRoom: () => Promise.resolve(),
  };

  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(OIDC_CONFIG)
    .useValue(oidc.config)
    .overrideProvider(SharingClient)
    .useValue(sharing)
    .overrideProvider(FilesClient)
    .useValue(filesClient)
    .overrideProvider(RealtimeClient)
    .useValue(realtime)
    .overrideProvider(UserClient)
    .useValue({
      findUsername: (sub: string) => Promise.resolve(USERNAMES[sub] ?? null),
    })
    // Link previews would fetch the web; any link serves a small image here.
    .overrideProvider(LinkPreviewService)
    .useValue({
      resolveNow: () => Promise.resolve(),
      fetchImage: () =>
        Promise.resolve({ body: Buffer.from("png"), contentType: "image/png" }),
    })
    .overrideProvider(GeocodingClient)
    .useValue({ search: () => Promise.resolve([]) })
    .compile();
  const app = moduleRef.createNestApplication();
  configureApp(app);
  await app.init();
  // Consumers declare their queues once the broker connection is up. Waiting
  // here keeps a short test file from closing the app mid-setup, which
  // amqp-connection-manager reports as an unhandled "Channel ended" error.
  const amqp = app.get(AmqpConnection);
  await Promise.all([
    amqp.consumeChannel.waitForConnect(),
    amqp.publishChannel.waitForConnect(),
  ]);

  return {
    app,
    prisma: app.get(PrismaService),
    broker,
    sharing,
    files,
    as(userId) {
      const set = headers.get(userId);
      if (!set) throw new Error(`no identity for ${userId}`);
      return set;
    },
    async close() {
      await app.close();
      await broker.close();
    },
  };
}

/** Polls `check` until it stops throwing (consumers attach asynchronously). */
export async function eventually<T>(
  check: () => Promise<T>,
  timeoutMs = 10_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      return await check();
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
}
