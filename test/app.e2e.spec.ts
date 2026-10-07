import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { mockDeep } from "jest-mock-extended";
import request = require("supertest");
import { AppModule } from "../src/app.module";
import { configureApp } from "../src/app.setup";
import { PrismaService } from "../src/prisma/prisma.service";

const IDENTITY = {
  "x-auth-request-user": "11111111-1111-4111-8111-111111111111",
  "x-auth-request-email": "u@example.com",
  "x-auth-request-preferred-username": "u",
  "x-auth-request-groups": "[]",
};

// Boots the real app through configureApp(), so the error filter and the
// validation pipe are the ones production runs.
describe("HTTP pipeline (e2e)", () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue(mockDeep<PrismaService>())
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
      detail: "Missing identity headers",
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
});
