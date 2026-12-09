// src/media/media.module.ts
import { Module } from '@nestjs/common';
import { MediaService } from './media.service';
import { MediaController } from './media.controller';
import { PrismaModule } from '../prisma/prisma.module';
import { WebPushModule } from '../notifications/web-push.module';
@Module({
  imports: [PrismaModule, WebPushModule],
  controllers: [MediaController],
  providers: [MediaService],
  exports: [MediaService],
})
export class MediaModule {}