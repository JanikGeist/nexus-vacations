import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { mockDeep } from "jest-mock-extended";
import request = require("supertest");
import { AppModule } from "../src/app.module";
import { configureApp } from "../src/app.setup";
import { PrismaService } from "../src/prisma/prisma.service";
import { SharingClient } from "../src/sharing/sharing.client";
import { OIDC_CONFIG } from "@janikgeist/nexus-authz";
import { createTestOidc, type TestOidc } from "@janikgeist/nexus-authz/testing";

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

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue(prisma)
      .overrideProvider(SharingClient)
      .useValue(sharing)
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

    it("refuses someone who is not a member of the trip", async () => {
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
        .expect(403);
      expect(sharing.setResourceOwner).not.toHaveBeenCalled();
    });
  });
});
