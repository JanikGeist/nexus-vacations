import { Module } from "@nestjs/common";
import { RealtimeClient } from "./realtime.client";

@Module({
  providers: [RealtimeClient],
  exports: [RealtimeClient],
})
export class RealtimeModule {}
