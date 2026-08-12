import { Module } from "@nestjs/common";
import { SharingClient } from "./sharing.client";

@Module({
  providers: [SharingClient],
  exports: [SharingClient],
})
export class SharingModule {}
