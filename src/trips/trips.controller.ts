import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  Req,
  UseGuards,
} from "@nestjs/common";
import type { Request } from "express";
import { ForwardedIdentityGuard } from "../authz/forwarded-identity.guard";
import { CurrentIdentity } from "../authz/identity.decorator";
import type { Identity } from "../authz/identity";
import { TripsService } from "./trips.service";
import { CreateTripDto } from "./dto/create-trip.dto";
import { UpdateTripSettingsDto } from "./dto/update-trip-settings.dto";
import { CreateProposalDto } from "./dto/create-proposal.dto";
import { CastVoteDto } from "./dto/cast-vote.dto";
import { LockTripDto } from "./dto/lock-trip.dto";

// Traefik strips the whole `/api/vacations` prefix, so the primary resource is
// mounted at the root (`/api/vacations` -> list). Ids are UUIDs; both `:tripId`
// and `:proposalId` are constrained to a UUID shape so the sibling health
// controller served under the same stripped prefix (/health) is never captured
// as a trip id, regardless of controller registration order (mirrors nexus-todos).
const UUID =
  "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}";
const TRIP_ID = `:tripId(${UUID})`;
const PROPOSAL_ID = `:proposalId(${UUID})`;

@Controller("")
@UseGuards(ForwardedIdentityGuard)
export class TripsController {
  constructor(private readonly trips: TripsService) {}

  @Post()
  create(@CurrentIdentity() identity: Identity, @Body() dto: CreateTripDto) {
    return this.trips.create(identity.userId, dto);
  }

  @Get()
  list(@CurrentIdentity() identity: Identity, @Req() req: Request) {
    return this.trips.list(identity.userId, req);
  }

  @Get(TRIP_ID)
  get(
    @CurrentIdentity() identity: Identity,
    @Req() req: Request,
    @Param("tripId") tripId: string,
  ) {
    return this.trips.get(identity, req, tripId);
  }

  @Patch(`${TRIP_ID}/settings`)
  updateSettings(
    @CurrentIdentity() identity: Identity,
    @Param("tripId") tripId: string,
    @Body() dto: UpdateTripSettingsDto,
  ) {
    return this.trips.updateSettings(identity.userId, tripId, dto);
  }

  @Post(`${TRIP_ID}/lock`)
  lock(
    @CurrentIdentity() identity: Identity,
    @Param("tripId") tripId: string,
    @Body() dto: LockTripDto,
  ) {
    return this.trips.lock(identity.userId, tripId, dto);
  }

  @Post(`${TRIP_ID}/unlock`)
  unlock(
    @CurrentIdentity() identity: Identity,
    @Param("tripId") tripId: string,
  ) {
    return this.trips.unlock(identity.userId, tripId);
  }

  @Post(`${TRIP_ID}/proposals`)
  createProposal(
    @CurrentIdentity() identity: Identity,
    @Req() req: Request,
    @Param("tripId") tripId: string,
    @Body() dto: CreateProposalDto,
  ) {
    return this.trips.createProposal(identity, req, tripId, dto);
  }

  @Delete(`${TRIP_ID}/proposals/${PROPOSAL_ID}`)
  @HttpCode(204)
  deleteProposal(
    @CurrentIdentity() identity: Identity,
    @Req() req: Request,
    @Param("tripId") tripId: string,
    @Param("proposalId") proposalId: string,
  ) {
    return this.trips.deleteProposal(identity, req, tripId, proposalId);
  }

  @Put(`${TRIP_ID}/proposals/${PROPOSAL_ID}/vote`)
  castVote(
    @CurrentIdentity() identity: Identity,
    @Req() req: Request,
    @Param("tripId") tripId: string,
    @Param("proposalId") proposalId: string,
    @Body() dto: CastVoteDto,
  ) {
    return this.trips.castVote(identity, req, tripId, proposalId, dto);
  }

  @Delete(`${TRIP_ID}/proposals/${PROPOSAL_ID}/vote`)
  @HttpCode(204)
  removeVote(
    @CurrentIdentity() identity: Identity,
    @Req() req: Request,
    @Param("tripId") tripId: string,
    @Param("proposalId") proposalId: string,
  ) {
    return this.trips.removeVote(identity, req, tripId, proposalId);
  }
}
