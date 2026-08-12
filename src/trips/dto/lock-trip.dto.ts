import { IsUUID } from "class-validator";

export class LockTripDto {
  @IsUUID()
  proposalId!: string;
}
