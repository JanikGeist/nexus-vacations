import { ForbiddenException, INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { mockDeep, type DeepMockProxy } from "jest-mock-extended";
import type { AddressInfo } from "node:net";
import { configureApp } from "../../src/app.setup";
import { LiveController } from "../../src/live/live.controller";
import { LiveModule } from "../../src/live/live.module";
import { PresenceRegistry } from "../../src/live/presence.registry";
import { TripsService } from "../../src/trips/trips.service";
import { TripEventBus } from "../../src/live/trip-events";
import { AccessTokenVerifier, OIDC_CONFIG } from "@nexusofconstructs/authz";
import {
  createTestOidc,
  type TestOidc,
} from "@nexusofconstructs/authz/testing";

const TRIP = "11111111-1111-4111-8111-111111111111";
let HEADERS: Record<string, string>;
let oidc: TestOidc;

// Signed by a local test issuer, verified for real by the guard (TKT-126).
beforeAll(async () => {
  oidc = await createTestOidc();
  HEADERS = await oidc.headers({
    userId: "alice",
    email: "alice@example.com",
    username: "Alice",
    roles: ["ROLE_USER"],
  });
});

/**
 * The live channel over a real HTTP server, because the parts most likely to
 * break are the ones a unit test cannot see: the SSE framing on the wire, the
 * guard, the UUID route constraints, and the global ValidationPipe (which is
 * `forbidNonWhitelisted`, so the presence body has to match exactly).
 */
describe("live channel over HTTP", () => {
  let app: INestApplication;
  let trips: DeepMockProxy<TripsService>;
  let bus: TripEventBus;
  let baseUrl: string;

  beforeAll(async () => {
    trips = mockDeep<TripsService>();
    trips.assertMember.mockResolvedValue({ owner: true, write: true });

    const moduleRef = await Test.createTestingModule({
      imports: [LiveModule],
      controllers: [LiveController],
      // TripsService is supplied directly rather than imported: the controller
      // only needs its membership check, and pulling in TripsModule would drag
      // Prisma and every outbound client along for a wire-format test.
      providers: [
        { provide: TripsService, useValue: trips },
        // No AuthzModule here, so the guard's verifier comes with the test issuer.
        AccessTokenVerifier,
        { provide: OIDC_CONFIG, useValue: oidc.config },
      ],
    }).compile();

    // The production pipeline, so the DTO and the error bodies behave here as
    // they do in production.
    app = moduleRef.createNestApplication();
    configureApp(app);
    bus = app.get(TripEventBus);
    await app.listen(0);

    const { port } = app.getHttpServer().address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    for (const controller of openStreams) controller.abort();
    await app.close();
  });

  /** Aborted in afterAll so a failed assertion cannot leave the server holding a socket. */
  const openStreams: AbortController[] = [];

  /**
   * Opens the stream, waits until it is really subscribed (its own `ready`
   * frame is the proof), runs `afterReady`, then reads on until `until` holds.
   *
   * The wait is the point: publishing before the subscription lands is a race
   * the test would lose silently, with the frame going nowhere.
   *
   * The stream is deliberately left open and torn down in afterAll instead of
   * on return. Closing it here ends the connection server-side, which drops the
   * presence entry the connection id names — so a test that read the id and
   * then used it was racing its own cleanup, and lost as soon as the close
   * happened to win.
   */
  async function openStream(
    until: (text: string) => boolean,
    afterReady?: () => void,
  ): Promise<{ text: string; contentType: string | null }> {
    const controller = new AbortController();
    openStreams.push(controller);
    const res = await fetch(`${baseUrl}/${TRIP}/events`, {
      headers: HEADERS,
      signal: controller.signal,
    });

    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let text = "";
    const readMore = async (done: (t: string) => boolean): Promise<void> => {
      while (!done(text)) {
        const chunk = await reader.read();
        if (chunk.done) return;
        text += decoder.decode(chunk.value, { stream: true });
      }
    };

    await readMore((t) => t.includes("event: ready"));
    afterReady?.();
    await readMore(until);

    return { text, contentType: res.headers.get("content-type") };
  }

  /** The connection id the stream handed the client in its opening frame. */
  function connectionIdFrom(text: string): string {
    return (
      JSON.parse(/event: ready\ndata: (.*)\n/.exec(text)![1]!) as {
        connectionId: string;
      }
    ).connectionId;
  }

  it("serves an event stream that opens with a usable connection id", async () => {
    const stream = await openStream((t) => t.includes("event: presence"));

    expect(stream.contentType).toContain("text/event-stream");
    // The client's retry hint, then the two frames it needs to start.
    expect(stream.text).toContain("retry: 3000");
    expect(stream.text).toContain("event: ready");
    expect(stream.text).toContain("event: presence");

    expect(connectionIdFrom(stream.text)).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("pushes a mutation to a listening client as its own frame", async () => {
    const stream = await openStream(
      (t) => t.includes("event: vote.changed"),
      () =>
        bus.emit(TRIP, {
          type: "vote.changed",
          actorUserId: null,
          proposalId: "p1",
        }),
    );

    expect(stream.text).toContain(
      `event: vote.changed\ndata: {"type":"vote.changed","actorUserId":null,"proposalId":"p1"}`,
    );
  });

  it("rejects a request with no identity headers", async () => {
    const res = await fetch(`${baseUrl}/${TRIP}/events`);

    expect(res.status).toBe(401);
    await res.body?.cancel();
  });

  it("does not capture /health as a trip id", async () => {
    // The UUID route constraint is the only thing standing between the sibling
    // health route and this controller's catch-all-looking paths.
    const res = await fetch(`${baseUrl}/health/events`, { headers: HEADERS });

    expect(res.status).toBe(404);
    await res.body?.cancel();
  });

  describe("presence", () => {
    it("accepts a heartbeat for a live connection", async () => {
      // Still open: a heartbeat is only meaningful for a connection the server
      // is still holding, which is exactly what this asserts.
      const stream = await openStream((t) => t.includes("event: presence"));

      const res = await fetch(`${baseUrl}/${TRIP}/presence`, {
        method: "POST",
        headers: { ...HEADERS, "content-type": "application/json" },
        body: JSON.stringify({
          connectionId: connectionIdFrom(stream.text),
          view: {
            kind: "composing",
            id: "22222222-2222-4222-8222-222222222222",
          },
        }),
      });

      expect(res.status).toBe(204);
    });

    it("tells a client with a stale connection id to reopen the stream", async () => {
      const res = await fetch(`${baseUrl}/${TRIP}/presence`, {
        method: "POST",
        headers: { ...HEADERS, "content-type": "application/json" },
        body: JSON.stringify({
          connectionId: "33333333-3333-4333-8333-333333333333",
          view: { kind: "trip" },
        }),
      });

      expect(res.status).toBe(410);
    });

    it("rejects a view kind it does not know", async () => {
      const res = await fetch(`${baseUrl}/${TRIP}/presence`, {
        method: "POST",
        headers: { ...HEADERS, "content-type": "application/json" },
        body: JSON.stringify({
          connectionId: "33333333-3333-4333-8333-333333333333",
          view: { kind: "spying" },
        }),
      });

      expect(res.status).toBe(400);
      expect(res.headers.get("content-type")).toMatch(
        /^application\/problem\+json/,
      );
      const body = (await res.json()) as { errors: { field: string }[] };
      expect(body.errors.map((e) => e.field)).toContain("view.kind");
    });

    it("rejects a scoped view with no id", async () => {
      const res = await fetch(`${baseUrl}/${TRIP}/presence`, {
        method: "POST",
        headers: { ...HEADERS, "content-type": "application/json" },
        body: JSON.stringify({
          connectionId: "33333333-3333-4333-8333-333333333333",
          view: { kind: "proposal" },
        }),
      });

      expect(res.status).toBe(400);
    });
  });
  describe("ping", () => {
    it("reaches everyone in the trip as a ping frame", async () => {
      const stream = await openStream(
        (t) => t.includes("event: ping"),
        () => {
          void fetch(`${baseUrl}/${TRIP}/ping`, {
            method: "POST",
            headers: { ...HEADERS, "content-type": "application/json" },
            body: JSON.stringify({ lat: 46.4, lng: 11.8 }),
          });
        },
      );

      const ping = JSON.parse(
        /event: ping\ndata: (.*)\n/.exec(stream.text)![1]!,
      ) as { username: string; lat: number; lng: number; ttlMs: number };
      expect(ping).toMatchObject({
        username: "Alice",
        lat: 46.4,
        lng: 11.8,
      });
      expect(ping.ttlMs).toBeGreaterThan(0);
    });

    it("rejects coordinates off the globe", async () => {
      const res = await fetch(`${baseUrl}/${TRIP}/ping`, {
        method: "POST",
        headers: { ...HEADERS, "content-type": "application/json" },
        body: JSON.stringify({ lat: 91, lng: 0 }),
      });

      expect(res.status).toBe(400);
    });

    it("refuses a non-member", async () => {
      trips.assertMember.mockRejectedValueOnce(new ForbiddenException());

      const res = await fetch(`${baseUrl}/${TRIP}/ping`, {
        method: "POST",
        headers: { ...HEADERS, "content-type": "application/json" },
        body: JSON.stringify({ lat: 46.4, lng: 11.8 }),
      });

      expect(res.status).toBe(403);
    });

    it("rate-limits a member pinging twice in a row", async () => {
      // Its own identity: the limiter is per member, and the test above has
      // already spent Alice's allowance a few milliseconds ago.
      const carol = {
        ...(await oidc.headers({ userId: "carol", username: "Carol" })),
        "content-type": "application/json",
      };
      const body = JSON.stringify({ lat: 1, lng: 1 });
      const post = () =>
        fetch(`${baseUrl}/${TRIP}/ping`, {
          method: "POST",
          headers: carol,
          body,
        });

      const first = await post();
      const second = await post();

      expect(first.status).toBe(202);
      expect(second.status).toBe(429);
    });
  });
});

describe("live channel on shutdown", () => {
  it("ends open streams so app.close() doesn't wait for them", async () => {
    const trips = mockDeep<TripsService>();
    trips.assertMember.mockResolvedValue({ owner: true, write: true });
    const moduleRef = await Test.createTestingModule({
      imports: [LiveModule],
      controllers: [LiveController],
      providers: [
        { provide: TripsService, useValue: trips },
        // No AuthzModule here, so the guard's verifier comes with the test issuer.
        AccessTokenVerifier,
        { provide: OIDC_CONFIG, useValue: oidc.config },
      ],
    }).compile();
    const app = moduleRef.createNestApplication();
    configureApp(app);
    await app.listen(0);
    const { port } = app.getHttpServer().address() as AddressInfo;

    const res = await fetch(`http://127.0.0.1:${port}/${TRIP}/events`, {
      headers: HEADERS,
    });
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let text = "";
    while (!text.includes("event: ready")) {
      const { value } = await reader.read();
      text += decoder.decode(value, { stream: true });
    }

    // Without closing the streams, close() hangs until Jest's timeout.
    await app.close();
    let done = false;
    while (!done) ({ done } = await reader.read());
  }, 5000);

  it("ends a stream that opens while the service is shutting down", async () => {
    const trips = mockDeep<TripsService>();
    trips.assertMember.mockResolvedValue({ owner: true, write: true });
    const moduleRef = await Test.createTestingModule({
      imports: [LiveModule],
      controllers: [LiveController],
      providers: [
        { provide: TripsService, useValue: trips },
        AccessTokenVerifier,
        { provide: OIDC_CONFIG, useValue: oidc.config },
      ],
    }).compile();
    const app = moduleRef.createNestApplication();
    configureApp(app);
    await app.listen(0);
    const { port } = app.getHttpServer().address() as AddressInfo;

    // closeAll() ran while this request was still checking membership.
    trips.assertMember.mockImplementation(async () => {
      app.get(PresenceRegistry).closeAll();
      return { owner: true, write: true };
    });
    const res = await fetch(`http://127.0.0.1:${port}/${TRIP}/events`, {
      headers: HEADERS,
    });
    const reader = res.body!.getReader();
    let done = false;
    while (!done) ({ done } = await reader.read());

    expect(app.get(PresenceRegistry).snapshot(TRIP)).toEqual([]);
    await app.close();
  }, 5000);
});
