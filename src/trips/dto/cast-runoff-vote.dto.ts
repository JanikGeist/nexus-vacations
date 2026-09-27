import { IsUUID } from "class-validator";

export class CastRunoffVoteDto {
  @IsUUID()
  proposalId!: string;
}
