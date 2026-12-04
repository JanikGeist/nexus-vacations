import { ApiProperty } from "@nestjs/swagger";

// Response shapes for the OpenAPI document, written with explicit decorators
// so the document is the same under `nest build` (Swagger plugin) and Jest.
// nexus-mcp turns the 200 schemas of the AI connector routes into each tool's
// output schema (TKT-180); runtime responses are built in TripsService.

const TRIP_STATUSES = ["PLANNING", "RUNOFF", "LOCKED"];

export class CountryView {
  @ApiProperty({ type: String, description: "ISO 3166-1 alpha-2." })
  code!: string;

  @ApiProperty({ type: String })
  name!: string;
}

export class LockedProposalView {
  @ApiProperty({ type: String, format: "uuid" })
  id!: string;

  @ApiProperty({ type: String, nullable: true })
  label!: string | null;

  @ApiProperty({ type: Number })
  lat!: number;

  @ApiProperty({ type: Number })
  lng!: number;
}

/** A trip in the list: its row, plus the destination once it is locked. */
export class TripListItemView {
  @ApiProperty({ type: String, format: "uuid" })
  id!: string;

  @ApiProperty({ type: String })
  name!: string;

  @ApiProperty({ type: String })
  createdBy!: string;

  @ApiProperty({ type: "integer", nullable: true })
  maxProposalsPerUser!: number | null;

  @ApiProperty({ type: Boolean })
  anonymousVoting!: boolean;

  @ApiProperty({
    type: String,
    nullable: true,
    description: "Departure country code (ISO 3166-1 alpha-2).",
  })
  originCountry!: string | null;

  @ApiProperty({ type: String, enum: TRIP_STATUSES })
  status!: string;

  @ApiProperty({ type: String, nullable: true })
  lockedProposalId!: string | null;

  @ApiProperty({ type: String, nullable: true })
  chatRoomId!: string | null;

  @ApiProperty({ type: String, format: "date-time" })
  createdAt!: string;

  @ApiProperty({ type: String, format: "date-time" })
  updatedAt!: string;

  @ApiProperty({
    type: () => LockedProposalView,
    nullable: true,
    description: "Null unless the trip is locked.",
  })
  lockedProposal!: LockedProposalView | null;
}

export class TripListPage {
  @ApiProperty({ type: () => [TripListItemView] })
  items!: TripListItemView[];

  @ApiProperty({
    type: String,
    nullable: true,
    description: "Pass as cursor for the next page; null on the last one.",
  })
  nextCursor!: string | null;
}

export class DestinationAirportView {
  @ApiProperty({ type: String })
  iata!: string;

  @ApiProperty({ type: String })
  name!: string;

  @ApiProperty({ type: String })
  country!: string;

  @ApiProperty({ type: Number, description: "Airport to the pin, km." })
  distanceKm!: number;
}

export class MeasuredFromView {
  @ApiProperty({ type: String })
  iata!: string;

  @ApiProperty({ type: String })
  name!: string;
}

export class DestinationInfoView {
  @ApiProperty({ type: () => CountryView, nullable: true })
  country!: CountryView | null;

  @ApiProperty({ type: () => DestinationAirportView, nullable: true })
  airport!: DestinationAirportView | null;

  @ApiProperty({ type: Number, nullable: true })
  distanceKm!: number | null;

  @ApiProperty({ type: () => MeasuredFromView, nullable: true })
  measuredFrom!: MeasuredFromView | null;

  @ApiProperty({ type: String, nullable: true })
  searchUrl!: string | null;
}

export class VoterView {
  @ApiProperty({ type: String })
  userId!: string;

  @ApiProperty({ type: String })
  username!: string;

  @ApiProperty({ type: String, enum: ["UP", "DOWN"] })
  value!: string;
}

export class ProposalView {
  @ApiProperty({ type: String, format: "uuid" })
  id!: string;

  @ApiProperty({ type: String, format: "uuid" })
  tripId!: string;

  @ApiProperty({ type: String })
  createdBy!: string;

  @ApiProperty({ type: String, nullable: true })
  label!: string | null;

  @ApiProperty({ type: Number })
  lat!: number;

  @ApiProperty({ type: Number })
  lng!: number;

  @ApiProperty({ type: Boolean })
  isFinalist!: boolean;

  @ApiProperty({ type: String, format: "date-time" })
  createdAt!: string;

  @ApiProperty({ type: "integer" })
  upvotes!: number;

  @ApiProperty({ type: "integer" })
  downvotes!: number;

  @ApiProperty({
    type: String,
    enum: ["UP", "DOWN"],
    nullable: true,
    description: "The caller's own vote.",
  })
  myVote!: string | null;

  @ApiProperty({ type: "integer" })
  commentCount!: number;

  @ApiProperty({ type: () => DestinationInfoView })
  destination!: DestinationInfoView;

  @ApiProperty({
    type: () => [VoterView],
    required: false,
    description: "Left out under anonymous voting.",
  })
  voters?: VoterView[];
}

export class RunoffVoterView {
  @ApiProperty({ type: String })
  userId!: string;

  @ApiProperty({ type: String })
  username!: string;
}

export class RunoffResultView extends RunoffVoterView {
  @ApiProperty({ type: String, format: "uuid" })
  proposalId!: string;
}

export class RunoffView {
  @ApiProperty({ type: [String] })
  finalistIds!: string[];

  @ApiProperty({ type: "integer" })
  votesCast!: number;

  @ApiProperty({ type: String, nullable: true })
  myVote!: string | null;

  @ApiProperty({
    type: "object",
    nullable: true,
    additionalProperties: { type: "integer" },
    description: "Votes per finalist id; null while hidden from the caller.",
  })
  tallies!: Record<string, number> | null;

  @ApiProperty({ type: () => [RunoffVoterView], required: false })
  voters?: RunoffVoterView[];

  @ApiProperty({ type: () => [RunoffResultView], required: false })
  results?: RunoffResultView[];
}

export class AccessView {
  @ApiProperty({ type: Boolean })
  owner!: boolean;

  @ApiProperty({ type: Boolean })
  write!: boolean;
}

/** One trip with its proposals, as `GET /:tripId` returns it. */
export class TripDetailView {
  @ApiProperty({ type: String, format: "uuid" })
  id!: string;

  @ApiProperty({ type: String })
  name!: string;

  @ApiProperty({ type: String })
  createdBy!: string;

  @ApiProperty({ type: "integer", nullable: true })
  maxProposalsPerUser!: number | null;

  @ApiProperty({ type: Boolean })
  anonymousVoting!: boolean;

  @ApiProperty({ type: () => CountryView, nullable: true })
  originCountry!: CountryView | null;

  @ApiProperty({ type: String, enum: TRIP_STATUSES })
  status!: string;

  @ApiProperty({ type: String, nullable: true })
  lockedProposalId!: string | null;

  @ApiProperty({ type: String, nullable: true })
  chatRoomId!: string | null;

  @ApiProperty({ type: String, format: "date-time" })
  createdAt!: string;

  @ApiProperty({ type: String, format: "date-time" })
  updatedAt!: string;

  @ApiProperty({ type: () => CountryView, nullable: true })
  effectiveOriginCountry!: CountryView | null;

  @ApiProperty({ type: Boolean })
  originOverridden!: boolean;

  @ApiProperty({ type: () => AccessView })
  myAccess!: AccessView;

  @ApiProperty({ type: () => RunoffView, nullable: true })
  runoff!: RunoffView | null;

  @ApiProperty({ type: () => [ProposalView] })
  proposals!: ProposalView[];
}

/** A comment as the AI sees it: no user id, no attachment ids. */
export class CommentSummaryView {
  @ApiProperty({ type: String, format: "uuid" })
  id!: string;

  @ApiProperty({ type: String })
  username!: string;

  @ApiProperty({ type: String })
  text!: string;

  @ApiProperty({ type: String, format: "date-time" })
  createdAt!: string;

  @ApiProperty({ type: "integer", description: "Attached images." })
  photos!: number;
}

export class CommentSummaryPage {
  @ApiProperty({ type: () => [CommentSummaryView] })
  items!: CommentSummaryView[];

  @ApiProperty({ type: String, nullable: true })
  nextCursor!: string | null;
}

export class TripMemberSummaryView {
  @ApiProperty({ type: String })
  username!: string;

  @ApiProperty({ type: String, enum: ["owner", "editor", "viewer"] })
  role!: string;

  @ApiProperty({ type: Boolean })
  canEdit!: boolean;
}

export class TripMemberSummaryPage {
  @ApiProperty({ type: () => [TripMemberSummaryView] })
  items!: TripMemberSummaryView[];

  @ApiProperty({ type: String, nullable: true, description: "Always null." })
  nextCursor!: string | null;
}
