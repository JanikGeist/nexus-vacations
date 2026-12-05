import { randomUUID } from "node:crypto";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import request = require("supertest");
import { openApiOperations } from "@nexusofconstructs/testing";
import { ALICE, BOB, CAROL, startApp, type IntegrationApp } from "./harness";

/**
 * Who may do what on Alice's trip, on a real database, rebuilt before every
 * case: the trip, two proposals, her vote, a comment with a photo, and Carol
 * on it with read access. Bob (an outsider) gets a 404 for all of it, as if
 * the trip didn't exist; Carol may look but not change (403). Trips, proposals,
 * votes and comments must be unchanged afterwards, and no response may reveal
 * Alice's trip to Bob. Every route is listed: a new one without an entry fails
 * "covers every route".
 */
interface World {
  trip: string;
  proposal: string;
  second: string;
  comment: string;
  attachment: string;
  link: string;
  share: string;
  tag: string;
}

type Method = "get" | "post" | "put" | "patch" | "delete";

interface Case {
  name: string;
  operation: string;
  userId: string;
  call: (w: World) => { path: string; body?: object };
  status: number | number[];
}

const T = "/{tripId}";
const P = `${T}/proposals/{proposalId}`;
const C = `${P}/comments/{commentId}`;

/** Every trip route, as one caller, with its path and body. */
const ROUTES: Array<[string, (w: World) => { path: string; body?: object }]> = [
  [`GET ${T}`, (w) => ({ path: `/${w.trip}` })],
  [`PATCH ${T}`, (w) => ({ path: `/${w.trip}`, body: { name: "renamed" } })],
  [`DELETE ${T}`, (w) => ({ path: `/${w.trip}` })],
  [
    `PATCH ${T}/settings`,
    (w) => ({ path: `/${w.trip}/settings`, body: { anonymousVoting: true } }),
  ],
  [
    `POST ${T}/lock`,
    (w) => ({ path: `/${w.trip}/lock`, body: { proposalId: w.proposal } }),
  ],
  [`POST ${T}/unlock`, (w) => ({ path: `/${w.trip}/unlock` })],
  [
    `POST ${T}/runoff`,
    (w) => ({
      path: `/${w.trip}/runoff`,
      body: { proposalIds: [w.proposal, w.second] },
    }),
  ],
  [`DELETE ${T}/runoff`, (w) => ({ path: `/${w.trip}/runoff` })],
  [
    `PUT ${T}/runoff/vote`,
    (w) => ({
      path: `/${w.trip}/runoff/vote`,
      body: { proposalId: w.proposal },
    }),
  ],
  [`DELETE ${T}/runoff/vote`, (w) => ({ path: `/${w.trip}/runoff/vote` })],
  [
    `POST ${T}/proposals`,
    (w) => ({
      path: `/${w.trip}/proposals`,
      body: { lat: 1, lng: 2, label: "x" },
    }),
  ],
  [`DELETE ${P}`, (w) => ({ path: `/${w.trip}/proposals/${w.proposal}` })],
  [
    `PUT ${P}/vote`,
    (w) => ({
      path: `/${w.trip}/proposals/${w.proposal}/vote`,
      body: { value: "down" },
    }),
  ],
  [
    `DELETE ${P}/vote`,
    (w) => ({ path: `/${w.trip}/proposals/${w.proposal}/vote` }),
  ],
  [
    `POST ${P}/comments`,
    (w) => ({
      path: `/${w.trip}/proposals/${w.proposal}/comments`,
      body: { body: "x" },
    }),
  ],
  [
    `GET ${P}/comments`,
    (w) => ({ path: `/${w.trip}/proposals/${w.proposal}/comments` }),
  ],
  [
    `GET ${P}/comments/summary`,
    (w) => ({ path: `/${w.trip}/proposals/${w.proposal}/comments/summary` }),
  ],
  [
    `DELETE ${C}`,
    (w) => ({
      path: `/${w.trip}/proposals/${w.proposal}/comments/${w.comment}`,
    }),
  ],
  [
    `GET ${C}/attachments/{attachmentId}/content`,
    (w) => ({
      path: `/${w.trip}/proposals/${w.proposal}/comments/${w.comment}/attachments/${w.attachment}/content`,
    }),
  ],
  [
    `GET ${C}/links/{linkId}/image`,
    (w) => ({
      path: `/${w.trip}/proposals/${w.proposal}/comments/${w.comment}/links/${w.link}/image`,
    }),
  ],
  [`POST ${T}/chat`, (w) => ({ path: `/${w.trip}/chat` })],
  [`GET ${T}/access`, (w) => ({ path: `/${w.trip}/access` })],
  [`GET ${T}/access/summary`, (w) => ({ path: `/${w.trip}/access/summary` })],
  [
    `DELETE ${T}/access/{shareId}`,
    (w) => ({ path: `/${w.trip}/access/${w.share}` }),
  ],
  [
    `POST ${T}/presence`,
    (w) => ({
      path: `/${w.trip}/presence`,
      body: { connectionId: randomUUID(), view: { kind: "trip" } },
    }),
  ],
  [
    `POST ${T}/ping`,
    (w) => ({ path: `/${w.trip}/ping`, body: { lat: 1, lng: 2 } }),
  ],
];

/** What a read-only member may still do; the rest is a 403 for her. */
const CAROL_MAY = new Set([
  `GET ${T}`,
  // Read-only members take part in the discussion (decided 2026-10-19).
  `POST ${P}/comments`,
  `GET ${P}/comments`,
  `GET ${P}/comments/summary`,
  `GET ${C}/attachments/{attachmentId}/content`,
  `GET ${C}/links/{linkId}/image`,
  `POST ${T}/chat`,
  `GET ${T}/access`,
  `GET ${T}/access/summary`,
  `POST ${T}/presence`,
  `POST ${T}/ping`,
]);

const CASES: Case[] = [
  // An outsider: the trip doesn't exist for him.
  ...ROUTES.map(([operation, call]): Case => ({
    name: `Bob: ${operation}`,
    operation,
    userId: BOB,
    call,
    // A presence beat names a stream first: an unknown one is a 410.
    status: operation === `POST ${T}/presence` ? [404, 410] : 404,
  })),
  // A read-only member looks, but doesn't change anything.
  ...ROUTES.filter(([operation]) => !CAROL_MAY.has(operation)).map(
    ([operation, call]): Case => ({
      name: `Carol: ${operation}`,
      operation,
      userId: CAROL,
      call,
      status: 403,
    }),
  ),
];

const OWN = [
  { operation: "GET /health", method: "get" as const, path: "/health" },
  { operation: "GET /", method: "get" as const, path: "/" },
  {
    operation: "POST /",
    method: "post" as const,
    path: "/",
    body: { name: "bob's trip" },
  },
  { operation: "GET /countries", method: "get" as const, path: "/countries" },
  {
    operation: "GET /places",
    method: "get" as const,
    path: "/places?q=lisbon",
  },
];

/** Long-lived: covered by the live tests. */
const STREAM = [`GET ${T}/events`];

describe("trip membership (real MySQL)", () => {
  let it_: IntegrationApp;
  let w: World;

  function send(
    userId: string,
    method: Method,
    { path, body }: { path: string; body?: object },
  ) {
    const req = request(it_.app.getHttpServer())
      [method](path)
      .set(it_.as(userId));
    return body ? req.send(body) : req;
  }

  const rows = () =>
    Promise.all([
      it_.prisma.trip.findMany({ orderBy: { id: "asc" } }),
      it_.prisma.proposal.findMany({ orderBy: { id: "asc" } }),
      it_.prisma.vote.findMany({
        orderBy: [{ proposalId: "asc" }, { userId: "asc" }],
      }),
      it_.prisma.runoffVote.findMany(),
      it_.prisma.comment.findMany({ orderBy: { id: "asc" } }),
      it_.prisma.commentAttachment.findMany({ orderBy: { id: "asc" } }),
    ]);

  function expectNoLeak(text: string, sent: string): void {
    for (const value of Object.values(w)) {
      if (!sent.includes(value)) expect(text).not.toContain(value);
    }
  }

  beforeAll(async () => {
    it_ = await startApp();
  });

  afterAll(async () => {
    await it_.close();
  }, 30_000);

  beforeEach(async () => {
    await it_.prisma.trip.deleteMany();
    it_.sharing.owners.clear();
    it_.sharing.shares.clear();

    const tag = `alice${randomUUID().slice(0, 8)}`;
    const trip = (
      await send(ALICE, "post", { path: "/", body: { name: `${tag} trip` } })
    ).body.id as string;
    await it_.sharing.setResourceOwner(trip, ALICE);
    const share = it_.sharing.share(trip, CAROL, false);
    const propose = async (label: string) =>
      (
        await send(ALICE, "post", {
          path: `/${trip}/proposals`,
          body: { lat: 38.7, lng: -9.1, label },
        })
      ).body.id as string;
    const proposal = await propose(`${tag} lisbon`);
    const second = await propose(`${tag} porto`);
    await send(ALICE, "put", {
      path: `/${trip}/proposals/${proposal}/vote`,
      body: { value: "up" },
    }).then((r) => expect(r.status).toBeLessThan(300));
    const photo = randomUUID();
    it_.files.set(photo, {
      ownerUserId: ALICE,
      filename: "beach.jpg",
      contentType: "image/jpeg",
    });
    const comment = (
      await send(ALICE, "post", {
        path: `/${trip}/proposals/${proposal}/comments`,
        body: { body: `${tag} looks great`, photoFileIds: [photo] },
      })
    ).body.id as string;
    const attachment = (
      await it_.prisma.commentAttachment.findFirstOrThrow({
        where: { commentId: comment },
      })
    ).id;
    // A link preview in her comment, as the preview worker leaves it.
    const link = (
      await it_.prisma.commentLink.create({
        data: {
          commentId: comment,
          url: "https://example.com/beach",
          status: "READY",
          imageUrl: "https://example.com/beach.png",
        },
      })
    ).id;
    w = { trip, proposal, second, comment, attachment, link, share, tag };
    expect(Object.values(w).every(Boolean)).toBe(true);
  });

  it("covers every route of the API", () => {
    const document = SwaggerModule.createDocument(
      it_.app,
      new DocumentBuilder().build(),
    );
    const listed = new Set([
      ...ROUTES.map(([o]) => o),
      ...OWN.map((c) => c.operation),
      ...STREAM,
    ]);
    expect(openApiOperations(document)).toEqual([...listed].sort());
  });

  it.each(CASES)(
    "$name: $status, nothing changes",
    async ({ operation, userId, call, status }) => {
      const before = await rows();
      const sent = call(w);
      const method = operation.split(" ")[0]!.toLowerCase() as Method;
      const res = await send(userId, method, sent);
      expect([status].flat()).toContain(res.status);
      if (userId === BOB)
        expectNoLeak(res.text, sent.path + JSON.stringify(sent.body ?? {}));
      expect(await rows()).toEqual(before);
    },
  );

  it.each(OWN)(
    "$operation for Bob shows none of Alice's trip",
    async ({ method, path, body }) => {
      const res = await send(BOB, method, { path, body });
      expect(res.status).toBeLessThan(300);
      expectNoLeak(res.text, "");
    },
  );

  it("refuses Alice's photo in Bob's own trip", async () => {
    const own = (
      await send(BOB, "post", { path: "/", body: { name: "bob's" } })
    ).body.id as string;
    const proposal = (
      await send(BOB, "post", {
        path: `/${own}/proposals`,
        body: { lat: 1, lng: 2, label: "x" },
      })
    ).body.id as string;
    const photo = [...it_.files.keys()].at(-1)!;
    const res = await send(BOB, "post", {
      path: `/${own}/proposals/${proposal}/comments`,
      body: { photoFileIds: [photo] },
    });
    expect(res.status).toBe(403);
  });

  it("follows the trip's shares: a member while shared, an outsider after", async () => {
    await send(CAROL, "get", { path: `/${w.trip}` }).then((r) => {
      expect(r.status).toBe(200);
      expect(r.text).toContain(w.tag);
    });
    await send(CAROL, "get", { path: "/" }).then((r) =>
      expect(r.text).toContain(w.trip),
    );
    await send(CAROL, "get", {
      path: `/${w.trip}/proposals/${w.proposal}/comments/${w.comment}/links/${w.link}/image`,
    }).then((r) => expect(r.status).toBe(200));
    await send(ALICE, "delete", { path: `/${w.trip}/access/${w.share}` }).then(
      (r) => expect(r.status).toBeLessThan(300),
    );
    await send(CAROL, "get", { path: `/${w.trip}` }).then((r) =>
      expect(r.status).toBe(404),
    );
  });
});
