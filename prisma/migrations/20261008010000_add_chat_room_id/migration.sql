-- The nexus-realtime room for a trip's chat. Nullable because the room is
-- opened over HTTP after the trip row exists, best-effort: a trip that exists
-- without its chat is degraded, a trip create that fails because nexus-realtime
-- was down is lost. Existing trips are filled in by scripts/backfill-chat.ts.
ALTER TABLE `trips` ADD COLUMN `chat_room_id` VARCHAR(36) NULL;
