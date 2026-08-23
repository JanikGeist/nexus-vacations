import { IsNumber, Max, Min } from "class-validator";

/** Same coordinate bounds as CreateProposalDto — a ping is a point on the map. */
export class CreatePingDto {
  @IsNumber()
  @Min(-90)
  @Max(90)
  lat!: number;

  @IsNumber()
  @Min(-180)
  @Max(180)
  lng!: number;
}
