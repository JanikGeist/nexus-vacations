import { Type } from "class-transformer";
import { IsIn, IsUUID, ValidateIf, ValidateNested } from "class-validator";
import type { PresenceView } from "../presence.registry";

const SCOPED_KINDS = ["proposal", "comments", "composing"] as const;

export class PresenceViewDto {
  @IsIn(["trip", ...SCOPED_KINDS])
  kind!: PresenceView["kind"];

  /** Required for every kind but "trip", which is the whole trip and has none. */
  @ValidateIf((o: PresenceViewDto) => o.kind !== "trip")
  @IsUUID()
  id?: string;
}

export class UpdatePresenceDto {
  /** Handed to the client by the stream's own `ready` event. */
  @IsUUID()
  connectionId!: string;

  @ValidateNested()
  @Type(() => PresenceViewDto)
  view!: PresenceViewDto;
}

/**
 * Narrows the validated DTO to the union the registry stores, dropping an id
 * sent alongside kind "trip" rather than letting it ride along unused.
 */
export function toPresenceView(dto: PresenceViewDto): PresenceView {
  if (dto.kind === "trip" || !dto.id) return { kind: "trip" };
  return { kind: dto.kind, id: dto.id };
}
