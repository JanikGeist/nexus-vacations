import { Module } from "@nestjs/common";
import { GeocodingClient } from "./geocoding.client";

@Module({
  providers: [GeocodingClient],
  exports: [GeocodingClient],
})
export class GeocodingModule {}
