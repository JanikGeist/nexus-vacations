import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { mockDeep } from "jest-mock-extended";
import request = require("supertest");
import { AppModule } from "../src/app.module";
import { configureApp } from "../src/app.setup";
import { PrismaService } from "../src/prisma/prisma.service";
import { SharingClient } from "../src/sharing/sharing.client";
import { GeocodingClient } from "../src/geocoding/geocoding.client";
import { OIDC_CONFIG } from "@nexusofconstructs/authz";
import {
  createTestOidc,
  type TestOidc,
} from "@nexusofconstructs/authz/testing";

let IDENTITY: Record<string, string>;
let oidc: TestOidc;

// Signed by a local test issuer, verified for real by the guard (TKT-126).
beforeAll(async () => {
  oidc = await createTestOidc();
  IDENTITY = await oidc.headers({
    userId: "11111111-1111-4111-8111-111111111111",
    email: "u@example.com",
    username: "u",
    roles: ["ROLE_USER"],
  });
});

// Boots the real app through configureApp(), so the error filter and the
// validation pipe are the ones production runs.
describe("HTTP pipeline (e2e)", () => {
  let app: INestApplication;
  const prisma = mockDeep<PrismaService>();
  const sharing = mockDeep<SharingClient>();
  const geocoding = mockDeep<GeocodingClient>();

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue(prisma)
      .overrideProvider(SharingClient)
      .useValue(sharing)
      .overrideProvider(GeocodingClient)
      .useValue(geocoding)
      .overrideProvider(OIDC_CONFIG)
      .useValue(oidc.config)
      .compile();

    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it("serves /health without auth", async () => {
    await request(app.getHttpServer()).get("/health").expect(200);
  });

  it("401s without identity headers, as a Problem Details body", async () => {
    const res = await request(app.getHttpServer())
      .get("/")
      .set("X-Forwarded-Prefix", "/api/vacations")
      .expect(401)
      .expect("Content-Type", /^application\/problem\+json/);
    expect(res.body).toEqual({
      type: "about:blank",
      title: "Unauthorized",
      status: 401,
      detail: "Missing access token",
      instance: "/api/vacations/",
    });
  });

  it("pages the trip list, refusing limit > 200 or a bad cursor", async () => {
    sharing.listGrantedTripIds.mockResolvedValue([]);
    prisma.trip.findMany.mockResolvedValue([]);
    const res = await request(app.getHttpServer())
      .get("/")
      .query({ limit: 200 })
      .set(IDENTITY)
      .expect(200);
    expect(res.body).toEqual({ items: [], nextCursor: null });
    await request(app.getHttpServer())
      .get("/")
      .query({ limit: 201 })
      .set(IDENTITY)
      .expect(400);
    await request(app.getHttpServer())
      .get("/")
      .query({ cursor: "x" })
      .set(IDENTITY)
      .expect(400);
  });

  it("400s an unknown body field, naming it in errors", async () => {
    const res = await request(app.getHttpServer())
      .post("/")
      .set(IDENTITY)
      .send({ bogus: 1 })
      .expect(400)
      .expect("Content-Type", /^application\/problem\+json/);
    expect(res.body).toMatchObject({ status: 400, title: "Bad Request" });
    expect(res.body.errors).toContainEqual({
      field: "bogus",
      message: "property bogus should not exist",
    });
  });

  it("404s an unknown route as a Problem Details body", async () => {
    const res = await request(app.getHttpServer())
      .get("/no/such/route")
      .set(IDENTITY)
      .expect(404)
      .expect("Content-Type", /^application\/problem\+json/);
    expect(res.body).toMatchObject({ status: 404, title: "Not Found" });
  });

  describe("routing without inline route patterns (Express 5, TKT-133)", () => {
    const T = "22222222-2222-4222-8222-222222222222";
    const P = "33333333-3333-4333-8333-333333333333";
    const C = "44444444-4444-4444-8444-444444444444";

    // Literal routes beside the root GET /:tripId: they only work while they
    // are registered first (the inline UUID pattern used to keep them apart).
    it("serves GET /countries, not the :tripId route", async () => {
      const res = await request(app.getHttpServer())
        .get("/countries")
        .set(IDENTITY)
        .expect(200);
      expect(Array.isArray(res.body)).toBe(true);
    });

    it("serves GET /places, not the :tripId route", async () => {
      geocoding.search.mockResolvedValue([]);
      await request(app.getHttpServer())
        .get("/places?q=Rome")
        .set(IDENTITY)
        .expect(200, []);
      expect(geocoding.search).toHaveBeenCalledWith("Rome", undefined);
    });

    it.each([
      ["tripId", "get", "/not-a-uuid"],
      ["proposalId", "delete", `/${T}/proposals/not-a-uuid`],
      ["commentId", "delete", `/${T}/proposals/${P}/comments/not-a-uuid`],
      [
        "attachmentId",
        "get",
        `/${T}/proposals/${P}/comments/${C}/attachments/not-a-uuid/content`,
      ],
      [
        "linkId",
        "get",
        `/${T}/proposals/${P}/comments/${C}/links/not-a-uuid/image`,
      ],
      ["shareId", "delete", `/${T}/access/not-a-uuid`],
    ])(
      "answers a malformed %s with a 404 before any lookup",
      async (_param, method, path) => {
        prisma.trip.findUnique.mockClear();
        prisma.trip.findFirst.mockClear();
        sharing.checkAccess.mockClear();
        const res = await request(app.getHttpServer())
          [method as "get"](path)
          .set(IDENTITY)
          .expect(404)
          .expect("Content-Type", /^application\/problem\+json/);
        expect(res.body).toMatchObject({ status: 404, title: "Not Found" });
        expect(prisma.trip.findUnique).not.toHaveBeenCalled();
        expect(prisma.trip.findFirst).not.toHaveBeenCalled();
        expect(sharing.checkAccess).not.toHaveBeenCalled();
      },
    );
  });

  describe("POST /:tripId/chat", () => {
    const TRIP = "22222222-2222-4222-8222-222222222222";

    it("401s without identity headers", async () => {
      await request(app.getHttpServer()).post(`/${TRIP}/chat`).expect(401);
    });

    it("404s a trip that does not exist", async () => {
      prisma.trip.findUnique.mockResolvedValue(null);

      const res = await request(app.getHttpServer())
        .post(`/${TRIP}/chat`)
        .set(IDENTITY)
        .expect(404)
        .expect("Content-Type", /^application\/problem\+json/);
      expect(res.body).toMatchObject({ status: 404 });
    });

    it("is a 404 for someone who is not a member of the trip", async () => {
      prisma.trip.findUnique.mockResolvedValue({
        id: TRIP,
        name: "Sardinia",
        createdBy: "33333333-3333-4333-8333-333333333333",
        chatRoomId: null,
      } as never);
      sharing.checkAccess.mockResolvedValue(null);

      await request(app.getHttpServer())
        .post(`/${TRIP}/chat`)
        .set(IDENTITY)
        .expect(404);
      expect(sharing.setResourceOwner).not.toHaveBeenCalled();
    });
  });
  describe("GET /:tripId/access/summary", () => {
    const TRIP = "22222222-2222-4222-8222-222222222222";
    const ME = "11111111-1111-4111-8111-111111111111";

    it("401s without identity headers", async () => {
      await request(app.getHttpServer())
        .get(`/${TRIP}/access/summary`)
        .expect(401);
    });

    it("lists the owner and members by username, with no user or share ids", async () => {
      prisma.trip.findUnique.mockResolvedValue({
        id: TRIP,
        name: "Sardinia",
        createdBy: ME,
        chatRoomId: null,
      } as never);
      sharing.checkAccess.mockResolvedValue({ read: true, write: true });
      sharing.listMembersAsUser.mockResolvedValue([
        {
          shareId: "55555555-5555-4555-8555-555555555555",
          userId: "66666666-6666-4666-8666-666666666666",
          username: "mia",
          write: false,
          owner: false,
        },
        {
          shareId: "77777777-7777-4777-8777-777777777777",
          userId: "88888888-8888-4888-8888-888888888888",
          username: "ben",
          write: true,
          owner: false,
        },
      ]);

      const res = await request(app.getHttpServer())
        .get(`/${TRIP}/access/summary`)
        .set(IDENTITY)
        .expect(200);

      expect(res.body).toEqual({
        items: [
          { username: "u", role: "owner", canEdit: true },
          { username: "mia", role: "viewer", canEdit: false },
          { username: "ben", role: "editor", canEdit: true },
        ],
        nextCursor: null,
      });
      const json = JSON.stringify(res.body);
      expect(json).not.toMatch(/userId|shareId|6666|5555|7777|8888|1111/);
    });

    it("is a 404 for someone who is not a member of the trip", async () => {
      prisma.trip.findUnique.mockResolvedValue({
        id: TRIP,
        name: "Sardinia",
        createdBy: "33333333-3333-4333-8333-333333333333",
        chatRoomId: null,
      } as never);
      sharing.checkAccess.mockResolvedValue(null);

      await request(app.getHttpServer())
        .get(`/${TRIP}/access/summary`)
        .set(IDENTITY)
        .expect(404);
    });
  });
  describe("GET /:tripId/proposals/:proposalId/comments/summary", () => {
    const TRIP = "22222222-2222-4222-8222-222222222222";
    const PROPOSAL = "44444444-4444-4444-8444-444444444444";
    const ME = "11111111-1111-4111-8111-111111111111";
    const URL = `/${TRIP}/proposals/${PROPOSAL}/comments/summary`;

    const asMember = () => {
      prisma.trip.findUnique.mockResolvedValue({
        id: TRIP,
        name: "Sardinia",
        createdBy: ME,
        chatRoomId: null,
      } as never);
      sharing.checkAccess.mockResolvedValue({ read: true, write: true });
      prisma.proposal.findUnique.mockResolvedValue({
        id: PROPOSAL,
        tripId: TRIP,
      } as never);
    };

    it("401s without identity headers", async () => {
      await request(app.getHttpServer()).get(URL).expect(401);
    });

    it("lists username, text and time, without user or attachment ids", async () => {
      asMember();
      prisma.comment.findMany.mockResolvedValue([
        {
          id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          proposalId: PROPOSAL,
          userId: "99999999-9999-4999-8999-999999999999",
          username: "anna",
          body: "Rome is too hot in July",
          createdAt: new Date("2026-12-01T10:00:00.000Z"),
          _count: { attachments: 2 },
        },
      ] as never);

      const res = await request(app.getHttpServer())
        .get(URL)
        .set(IDENTITY)
        .expect(200);

      expect(res.body).toEqual({
        items: [
          {
            id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            username: "anna",
            text: "Rome is too hot in July",
            createdAt: "2026-12-01T10:00:00.000Z",
            photos: 2,
          },
        ],
        nextCursor: null,
      });
      expect(JSON.stringify(res.body)).not.toMatch(/userId|9999|attachments/);
    });

    it("pages with limit and nextCursor", async () => {
      asMember();
      const row = (n: number) => ({
        id: `aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa${n}`,
        proposalId: PROPOSAL,
        userId: "99999999-9999-4999-8999-999999999999",
        username: "anna",
        body: `c${n}`,
        createdAt: new Date("2026-12-01T10:00:00.000Z"),
        _count: { attachments: 0 },
      });
      prisma.comment.findMany.mockResolvedValue([
        row(1),
        row(2),
        row(3),
      ] as never);

      const res = await request(app.getHttpServer())
        .get(`${URL}?limit=2`)
        .set(IDENTITY)
        .expect(200);

      expect(res.body.items).toHaveLength(2);
      expect(res.body.nextCursor).toBe(row(2).id);
      expect(prisma.comment.findMany).toHaveBeenLastCalledWith(
        expect.objectContaining({ take: 3 }),
      );
    });

    it("rejects a limit above 200", async () => {
      await request(app.getHttpServer())
        .get(`${URL}?limit=201`)
        .set(IDENTITY)
        .expect(400);
    });

    it("is a 404 for someone who is not a member of the trip", async () => {
      prisma.trip.findUnique.mockResolvedValue({
        id: TRIP,
        name: "Sardinia",
        createdBy: "33333333-3333-4333-8333-333333333333",
        chatRoomId: null,
      } as never);
      sharing.checkAccess.mockResolvedValue(null);

      await request(app.getHttpServer()).get(URL).set(IDENTITY).expect(404);
    });
  });
});
