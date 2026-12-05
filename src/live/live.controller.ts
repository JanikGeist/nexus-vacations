import {
  Body,
  Controller,
  Get,
  GoneException,
  HttpCode,
  HttpException,
  Logger,
  Post,
  Req,
  Res,
  UseGuards,
} from "@nestjs/common";
import { UuidParam } from "@nexusofconstructs/http";
import {
  CurrentIdentity,
  ForwardedIdentityGuard,
  type Identity,
} from "@nexusofconstructs/authz";
import { randomUUID } from "node:crypto";
import type { Request, Response } from "express";
import { TripsService } from "../trips/trips.service";
import { TRIP_ID } from "../trips/route-params";
import { LiveService } from "./live.service";
import { TripEventBus, type TripEvent } from "./trip-events";
import { toPresenceView, UpdatePresenceDto } from "./dto/update-presence.dto";
import { CreatePingDto } from "./dto/create-ping.dto";

/** Comment frames that keep the connection (and any proxy on it) warm. */
const KEEPALIVE_MS = 20_000;

/**
 * How often an open stream re-checks that the viewer is still on the trip.
 *
 * Membership is checked once at connect, but a stream can outlive a revoked
 * share by hours — so it is re-checked on a slow timer rather than on every
 * heartbeat, which would put a nexus-sharing round-trip on a 20s-per-viewer
 * loop for a permission that changes approximately never.
 */
const REAUTHORIZE_MS = 300_000;

/** Told to the client so the heartbeat interval lives in one place: here. */
const HEARTBEAT_HINT_MS = 20_000;

/**
 * The live channel for one trip: an SSE stream out, a presence heartbeat in.
 *
 * Registered by TripsModule rather than a module of its own — it needs
 * TripsService for the membership check, while LiveModule stays a leaf that
 * TripsService can depend on for publishing. That keeps the dependency in one
 * direction instead of a cycle.
 */
@Controller("")
@UseGuards(ForwardedIdentityGuard)
export class LiveController {
  private readonly logger = new Logger(LiveController.name);

  constructor(
    private readonly trips: TripsService,
    private readonly live: LiveService,
    private readonly events: TripEventBus,
  ) {}

  /**
   * Server-sent events for a trip: presence snapshots plus every mutation any
   * member makes.
   *
   * SSE rather than a WebSocket because the traffic is one-directional and a
   * plain GET passes the existing Traefik + oauth2-proxy cookie gate with no
   * upgrade handling — the reverse direction is the presence POST below.
   */
  @Get(`${TRIP_ID}/events`)
  async stream(
    @CurrentIdentity() identity: Identity,
    @Req() req: Request,
    @UuidParam("tripId") tripId: string,
    @Res() res: Response,
  ): Promise<void> {
    await this.trips.assertMember(identity, req, tripId);

    res.setHeader("Content-Type", "text/event-stream");
    // no-transform also tells any compressing proxy to keep its hands off —
    // a buffered event stream is a broken one.
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders();

    const connectionId = randomUUID();
    let closed = false;

    const teardown = (): void => {
      if (closed) return;
      closed = true;
      clearInterval(keepalive);
      clearInterval(reauthorize);
      unsubscribe();
      this.live.leave(tripId, connectionId);
      res.end();
    };

    const keepalive = setInterval(() => {
      res.write(": keepalive\n\n");
    }, KEEPALIVE_MS);

    const reauthorize = setInterval(() => {
      void this.trips.assertMember(identity, req, tripId).catch(() => {
        this.logger.log(
          `Closing stream for ${identity.userId} on trip ${tripId} — access ended`,
        );
        writeFrame(res, "revoked", {});
        teardown();
      });
    }, REAUTHORIZE_MS);

    // Subscribed before joining, so this client is among the recipients of the
    // presence snapshot its own arrival produces.
    const unsubscribe = this.events.subscribe(tripId, (event: TripEvent) => {
      writeFrame(res, event.type, event);
    });

    req.on("close", teardown);

    // The client cannot heartbeat until it knows its connection id, so this
    // frame is what makes the presence POST below addressable.
    res.write(`retry: 3000\n\n`);
    writeFrame(res, "ready", {
      connectionId,
      heartbeatMs: HEARTBEAT_HINT_MS,
      userId: identity.userId,
    });

    const joined = this.live.join(
      tripId,
      connectionId,
      identity.userId,
      identity.username || identity.userId,
      teardown,
    );
    // Shutting down: end it now, the client reconnects to the next instance.
    if (!joined) teardown();
  }

  /**
   * Heartbeat and view report for one open stream.
   *
   * Deliberately does not re-check membership: the connection id is an
   * unguessable value this process minted after a membership check, is scoped
   * to one trip, and is only usable by the identity that opened it — so the
   * check would be a nexus-sharing round-trip per viewer per 20 seconds to
   * re-answer a question the stream itself re-asks on its own timer.
   */
  @Post(`${TRIP_ID}/presence`)
  @HttpCode(204)
  updatePresence(
    @CurrentIdentity() identity: Identity,
    @UuidParam("tripId") tripId: string,
    @Body() dto: UpdatePresenceDto,
  ): void {
    const result = this.live.touch(
      tripId,
      dto.connectionId,
      identity.userId,
      toPresenceView(dto.view),
    );

    if (result === "unknown") {
      // 410 rather than 404: this names a connection that is gone, and the
      // client's move is to reopen the stream, not to retry the beat.
      throw new GoneException("Unknown connection — reopen the event stream");
    }
  }

  /**
   * "Look at this spot" — a point on the map, shown to everyone in the trip and
   * then forgotten.
   *
   * Nothing is written down, which is what separates it from a proposal: it is
   * a gesture for people planning together in the same room, not a candidate to
   * be voted on. Any member may ping, including a read-only one — the same rule
   * comments follow, and for the same reason: it changes nothing about the trip.
   */
  @Post(`${TRIP_ID}/ping`)
  @HttpCode(202)
  async ping(
    @CurrentIdentity() identity: Identity,
    @Req() req: Request,
    @UuidParam("tripId") tripId: string,
    @Body() dto: CreatePingDto,
  ): Promise<void> {
    await this.trips.assertMember(identity, req, tripId);

    const sent = this.live.ping(
      tripId,
      identity.userId,
      identity.username || identity.userId,
      { lat: dto.lat, lng: dto.lng },
    );

    if (!sent) {
      throw new HttpException("Slow down — one ping at a time", 429);
    }
  }
}

function writeFrame(res: Response, event: string, data: unknown): void {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}
