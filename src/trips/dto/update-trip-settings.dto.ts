import { IsBoolean, IsIn, IsInt, IsOptional, Min } from "class-validator";
import { KNOWN_COUNTRY_CODES } from "../../destinations/country-index";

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

  /**
   * ISO 3166-1 alpha-2, e.g. "DE". Drives each proposal's distance and
   * flight-search link. Pass null to unset — proposals then show no distance
   * and no link (members can still see one temporarily via ?origin= on
   * GET /:tripId, which does not touch this stored value).
   */
  @IsOptional()
  @IsIn(KNOWN_COUNTRY_CODES)
  originCountry?: string | null;
}
