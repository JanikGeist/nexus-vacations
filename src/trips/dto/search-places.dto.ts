import { Type } from "class-transformer";
import {
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from "class-validator";

export class SearchPlacesDto {
  /** Free-text place query, e.g. "Lisbon" or "Cinque Terre". */
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  q!: string;

  /**
   * Maximum suggestions to return (1-20). Defaults to the service's
   * GEOCODER_LIMIT.
   */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(20)
  limit?: number;
}
