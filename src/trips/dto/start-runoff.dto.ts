import { ArrayMinSize, ArrayUnique, IsArray, IsUUID } from "class-validator";

export class StartRunoffDto {
  /** The finalists. A runoff between one proposal is just a lock. */
  @IsArray()
  @ArrayMinSize(2)
  @ArrayUnique()
  @IsUUID("all", { each: true })
  proposalIds!: string[];
}
