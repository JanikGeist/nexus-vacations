import { IsIn } from "class-validator";

export class CastVoteDto {
  @IsIn(["up", "down"])
  value!: "up" | "down";
}
