import { PrismaModule } from "src/prisma/prisma.module";

import { Global, Module } from "@nestjs/common";

import { StorageService } from "./storage.service";
import { StoredFilesService } from "./stored-files.service";

@Global()
@Module({
  imports: [PrismaModule],
  providers: [StorageService, StoredFilesService],
  exports: [StorageService, StoredFilesService],
})
export class StorageModule {}
