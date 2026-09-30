import { Module } from "@nestjs/common";
import { FilesClient } from "./files.client";
import { FileCleanupConsumer } from "./file-cleanup.consumer";

@Module({
  providers: [FilesClient, FileCleanupConsumer],
  exports: [FilesClient],
})
export class FilesModule {}
