import { IsBoolean, IsInt, IsOptional, Min } from "class-validator";

export class UpdateTripSettingsDto {
  /** Caps how many proposals a single user may create for this trip. Pass null to remove the cap. */
  @IsOptional()
  @IsInt()
  @Min(1)
  maxProposalsPerUser?: number | null;

  /** When true, per-proposal vote responses omit voter userId/username — only aggregate counts remain. */
  @IsOptional()
  @IsBoolean()
  anonymousVoting?: boolean;
}
