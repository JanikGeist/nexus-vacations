import {
  ArrayMaxSize,
  IsArray,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from "class-validator";

/** How many images one comment may carry. */
export const MAX_COMMENT_ATTACHMENTS = 4;

export class CreateCommentDto {
  /**
   * Optional, because a photo needs no caption — but a comment with neither
   * text nor an attachment is rejected in the service, which is the only place
   * that can see both fields at once.
   */
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  body?: string;

  /**
   * ids of files the caller already uploaded to nexus-files in their own
   * session. Ownership is re-checked server-side before any of them is stored.
   */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_COMMENT_ATTACHMENTS)
  @IsUUID("all", { each: true })
  photoFileIds?: string[];
}
