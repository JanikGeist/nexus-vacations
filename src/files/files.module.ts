import { Module } from "@nestjs/common";
import { FilesClient } from "./files.client";

@Module({
  providers: [FilesClient],
  exports: [FilesClient],
})
export class FilesModule {}
