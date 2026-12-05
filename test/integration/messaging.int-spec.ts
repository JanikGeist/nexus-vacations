import { randomUUID } from "node:crypto";
import request = require("supertest");
import { createEnvelope, EVENTS_EXCHANGE } from "@nexusofconstructs/messaging";
import { FILE_DELETED } from "../../src/files/file-cleanup.consumer";
import {
  DELETED_USER_ID,
  USER_DELETED,
} from "../../src/trips/user-cleanup.consumer";
import { SHARE_REVOKED } from "../../src/trips/share-revocations.consumer";
import {
  ALICE,
  BOB,
  eventually,
  startApp,
  type IntegrationApp,
} from "./harness";

describe("messaging (real RabbitMQ)", () => {
  let it_: IntegrationApp;
  const http = () => request(it_.app.getHttpServer());

  /** `owner`'s trip with a proposal; returns both ids. */
  async function trip(
    owner: string,
  ): Promise<{ trip: string; proposal: string }> {
    const created = await http()
      .post("/")
      .set(it_.as(owner))
      .send({ name: "summer" })
      .expect(201);
    await it_.sharing.setResourceOwner(created.body.id, owner);
    const proposal = await http()
      .post(`/${created.body.id}/proposals`)
      .set(it_.as(owner))
      .send({ lat: 40.6, lng: 14.5, label: "amalfi" })
      .expect(201);
    return { trip: created.body.id, proposal: proposal.body.id };
  }

  /** A comment by `userId` with one photo of theirs; returns the photo's id. */
  async function photoComment(
    userId: string,
    t: { trip: string; proposal: string },
    body = "",
  ): Promise<string> {
    const photo = randomUUID();
    it_.files.set(photo, {
      ownerUserId: userId,
      filename: "p.jpg",
      contentType: "image/jpeg",
    });
    await http()
      .post(`/${t.trip}/proposals/${t.proposal}/comments`)
      .set(it_.as(userId))
      .send({ body, photoFileIds: [photo] })
      .expect(201);
    return photo;
  }

  beforeAll(async () => {
    it_ = await startApp();
  });

  afterAll(async () => {
    await it_.close();
  }, 30_000);

  it("removes a deleted photo from its comments, and an empty comment with it", async () => {
    const t = await trip(ALICE);
    const gone = await photoComment(ALICE, t);
    const kept = await photoComment(ALICE, t, "with words");
    const other = await photoComment(ALICE, t);

    await it_.broker.publishAs(
      "files",
      EVENTS_EXCHANGE,
      FILE_DELETED,
      createEnvelope(FILE_DELETED, { fileId: gone }, "nexus-files"),
    );
    await it_.broker.publishAs(
      "files",
      EVENTS_EXCHANGE,
      FILE_DELETED,
      createEnvelope(FILE_DELETED, { fileId: kept }, "nexus-files"),
    );

    await eventually(async () => {
      expect(
        await it_.prisma.commentAttachment.count({
          where: { fileId: { in: [gone, kept] } },
        }),
      ).toBe(0);
    });
    // The photo-only comment went; the one with words stays, without its photo.
    expect(
      await it_.prisma.comment.count({ where: { body: "with words" } }),
    ).toBe(1);
    expect(
      await it_.prisma.commentAttachment.count({ where: { fileId: other } }),
    ).toBe(1);
    expect(
      await it_.prisma.comment.count({ where: { proposalId: t.proposal } }),
    ).toBe(2);
  });

  it("removes a deleted user's trips and votes, and anonymises their proposals and comments elsewhere", async () => {
    const hers = await trip(ALICE);
    const bobs = await trip(BOB);
    it_.sharing.share(bobs.trip, ALICE, true);
    await http()
      .put(`/${bobs.trip}/proposals/${bobs.proposal}/vote`)
      .set(it_.as(ALICE))
      .send({ value: "up" })
      .expect((r) => expect(r.status).toBeLessThan(300));
    await http()
      .post(`/${bobs.trip}/proposals/${bobs.proposal}/comments`)
      .set(it_.as(ALICE))
      .send({ body: "count me in" })
      .expect(201);
    // Her proposal in Bob's trip, and her vote in his run-off between the two.
    const hersInBobs = await http()
      .post(`/${bobs.trip}/proposals`)
      .set(it_.as(ALICE))
      .send({ lat: 41.9, lng: 12.5, label: "rome" })
      .expect(201);
    await http()
      .post(`/${bobs.trip}/runoff`)
      .set(it_.as(BOB))
      .send({ proposalIds: [bobs.proposal, hersInBobs.body.id] })
      .expect((r) => expect(r.status).toBeLessThan(300));
    await http()
      .put(`/${bobs.trip}/runoff/vote`)
      .set(it_.as(ALICE))
      .send({ proposalId: hersInBobs.body.id })
      .expect((r) => expect(r.status).toBeLessThan(300));
    expect(
      await it_.prisma.runoffVote.count({ where: { userId: ALICE } }),
    ).toBe(1);

    await it_.broker.publishAs(
      "user",
      EVENTS_EXCHANGE,
      USER_DELETED,
      createEnvelope(USER_DELETED, { userId: ALICE }, "nexus-user"),
    );

    await eventually(async () => {
      expect(await it_.prisma.trip.count({ where: { id: hers.trip } })).toBe(0);
    });
    expect(await it_.prisma.vote.count({ where: { userId: ALICE } })).toBe(0);
    expect(
      await it_.prisma.runoffVote.count({ where: { userId: ALICE } }),
    ).toBe(0);
    const proposal = await it_.prisma.proposal.findUniqueOrThrow({
      where: { id: hersInBobs.body.id },
    });
    expect(proposal.createdBy).toBe(DELETED_USER_ID);
    const comment = await it_.prisma.comment.findFirstOrThrow({
      where: { body: "count me in" },
    });
    expect(comment.userId).toBe(DELETED_USER_ID);
    expect(await it_.prisma.trip.count({ where: { id: bobs.trip } })).toBe(1);
    expect(
      await it_.prisma.proposal.count({ where: { id: bobs.proposal } }),
    ).toBe(1);
  });

  it("drops a member's cached trip access when nexus-sharing reports the share revoked", async () => {
    const t = await trip(ALICE);
    const shareId = it_.sharing.share(t.trip, BOB);
    // Bob opens the trip: his membership is now cached for a minute.
    await http().get(`/${t.trip}`).set(it_.as(BOB)).expect(200);

    // Revoked in nexus-sharing, not through this service.
    it_.sharing.shares.delete(shareId);
    await http().get(`/${t.trip}`).set(it_.as(BOB)).expect(200);

    await it_.broker.publishAs(
      "sharing",
      EVENTS_EXCHANGE,
      SHARE_REVOKED,
      createEnvelope(
        SHARE_REVOKED,
        {
          shareId,
          resourceType: "trip",
          resourceId: t.trip,
          ownerUserId: ALICE,
          userId: BOB,
        },
        "nexus-sharing",
      ),
    );
    await eventually(async () => {
      await http().get(`/${t.trip}`).set(it_.as(BOB)).expect(404);
    });
  });

  it.each([
    [SHARE_REVOKED, "sharing", "vacations.share-revocations.dlq"],
    [USER_DELETED, "user", "vacations.user-cleanup.dlq"],
    [FILE_DELETED, "files", "vacations.file-cleanup.dlq"],
  ])(
    "parks a malformed %s in its dead-letter queue",
    async (routingKey, publisher, dlq) => {
      await it_.broker.publishAs(
        publisher,
        EVENTS_EXCHANGE,
        routingKey,
        createEnvelope(routingKey, {}, `nexus-${publisher}`),
      );
      await eventually(async () => {
        expect(await it_.broker.messageCount(dlq)).toBe(1);
      });
    },
  );
});
