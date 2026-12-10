// src/media/media.service.ts
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  DeleteObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { randomUUID } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { ConfirmMediaUploadDto } from './dto/media.dto';
import { WebPushService } from '../notifications/web-push.service';

@Injectable()
export class MediaService {
  private readonly logger = new Logger(MediaService.name);
  private s3Client: S3Client;
  private bucketName: string;

  private static readonly MAX_REACTIONS_PER_MEDIA = 500;
  private static readonly MAX_EMOJI_LENGTH = 16;

  private reactionQueues = new Map<string, Promise<unknown>>();

  constructor(
    private configService: ConfigService,
    private prisma: PrismaService,
    private webPushService: WebPushService,
  ) {
    this.s3Client = new S3Client({
      region: this.configService.get<string>('AWS_REGION') || 'auto',
      endpoint: this.configService.get<string>('S3_ENDPOINT'),
      forcePathStyle: true,
      credentials: {
        accessKeyId: this.configService.get<string>('AWS_ACCESS_KEY_ID') || '',
        secretAccessKey:
          this.configService.get<string>('AWS_SECRET_ACCESS_KEY') || '',
      },
    });
    this.bucketName =
      this.configService.get<string>('S3_BUCKET_NAME') || 'lovevault-media';
  }

  private async resolvePartnerAndSenderName(
    coupleId: string,
    senderId: string,
  ) {
    const [sender, couple, fallbackPartner] = await Promise.all([
      this.prisma.user.findUnique({
        where: { id: senderId },
        select: { fullName: true, partnerId: true },
      }),
      this.prisma.couple.findUnique({
        where: { id: coupleId },
        select: { user1Id: true, user2Id: true, sharedSettings: true },
      }),
      this.prisma.user.findFirst({
        where: { coupleId, id: { not: senderId } },
        select: { id: true },
      }),
    ]);

    const partnerId =
      (couple?.user1Id === senderId ? couple?.user2Id : couple?.user1Id) ||
      sender?.partnerId ||
      fallbackPartner?.id ||
      null;

    const settings = couple?.sharedSettings as Record<string, any> | null;
    const nickname = settings?.membersById?.[senderId]?.nickname;
    const senderName = nickname || sender?.fullName || 'Người ấy';

    return { partnerId, senderName };
  }

  async generatePresignedUrl(
    coupleId: string,
    filename: string,
    contentType: string,
  ) {
    const rawExt = filename.split('.').pop()?.toLowerCase() || 'jpg';
    const safeExt = rawExt.replace(/[^a-z0-9]/g, '') || 'jpg';
    const fileKey = `couples/${coupleId}/${Date.now()}_${randomUUID()}.${safeExt}`;

    const command = new PutObjectCommand({
      Bucket: this.bucketName,
      Key: fileKey,
      ContentType: contentType,
    });

    const uploadUrl = await getSignedUrl(this.s3Client, command, {
      expiresIn: 900,
    });
    const baseCdn =
      this.configService.get<string>('CDN_URL') ||
      `https://${this.bucketName}.s3.amazonaws.com`;
    const publicUrl = `${baseCdn.replace(/\/$/, '')}/${fileKey}`;

    return {
      uploadUrl,
      fileKey,
      publicUrl,
      remoteUrl: publicUrl,
    };
  }

  async confirmMediaUpload(
    coupleId: string,
    uploaderId: string,
    dto: ConfirmMediaUploadDto,
  ) {
    if (!dto.fileKey.startsWith(`couples/${coupleId}/`)) {
      throw new ForbiddenException(
        'fileKey không thuộc phạm vi phòng của cặp đôi hiện tại.',
      );
    }

    if (dto.idempotencyKey) {
      const existingByIdem = await this.prisma.coupleMedia.findUnique({
        where: { idempotencyKey: dto.idempotencyKey },
      });
      if (existingByIdem) {
        return existingByIdem;
      }
    }

    const existingByKey = await this.prisma.coupleMedia.findUnique({
      where: { fileKey: dto.fileKey },
    });
    if (existingByKey) {
      return existingByKey;
    }

    if (dto.caption === 'Hero Wallpaper') {
      const oldWallpapers = await this.prisma.coupleMedia.findMany({
        where: { coupleId, caption: 'Hero Wallpaper' },
      });
      for (const oldItem of oldWallpapers) {
        if (oldItem.fileKey) {
          await this.s3Client
            .send(
              new DeleteObjectCommand({
                Bucket: this.bucketName,
                Key: oldItem.fileKey,
              }),
            )
            .catch(() => null);
        }
      }
      if (oldWallpapers.length > 0) {
        await this.prisma.coupleMedia
          .deleteMany({
            where: { id: { in: oldWallpapers.map((w) => w.id) } },
          })
          .catch(() => null);
      }
    }

    const createdMedia = await this.prisma.$transaction(async (tx) => {
      const mediaRecord = await tx.coupleMedia.create({
        data: {
          coupleId,
          uploaderId,
          category: dto.category,
          mediaType: dto.mediaType,
          fileKey: dto.fileKey,
          remoteUrl: dto.remoteUrl,
          thumbnailUrl: dto.thumbnailUrl || null,
          caption: dto.caption || null,
          stamp: dto.stamp || null,
          durationSec: dto.durationSec ?? null,
          idempotencyKey: dto.idempotencyKey || null,
        },
      });

      if (dto.caption !== 'thumbnail' && dto.caption !== 'Hero Wallpaper') {
        await tx.post.create({
          data: {
            coupleId,
            authorId: uploaderId,
            content: dto.caption || dto.stamp || null,
            mediaUrls: [dto.remoteUrl],
            postType:
              dto.category === 'LOCKET_SNAP'
                ? 'DAILY_MOMENT'
                : dto.mediaType === 'VIDEO'
                  ? 'VIDEO_NOTE'
                  : 'MEMORY',
          },
        });
      }

      return mediaRecord;
    });

    if (dto.caption !== 'thumbnail' && dto.caption !== 'Hero Wallpaper') {
      try {
        const { partnerId, senderName } =
          await this.resolvePartnerAndSenderName(coupleId, uploaderId);
        this.logger.log(
          `[MediaPush] category=${dto.category} | uploader=${uploaderId} | partner=${partnerId}`,
        );

        if (partnerId) {
          const title =
            dto.category === 'LOCKET_SNAP'
              ? `${senderName} vừa gửi một Locket 📸`
              : dto.category === 'TIME_CAPSULE'
                ? `${senderName} vừa gửi một Hộp thư thời gian ⏳`
                : `${senderName} vừa thêm kỷ niệm mới 💖`;

          await this.webPushService.sendToUser(partnerId, {
            title,
            body:
              dto.caption || dto.stamp || 'Chạm để xem khoảnh khắc mới nhất!',
            url: '/',
          });
        }
      } catch (err: any) {
        this.logger.error(
          `[MediaPush] Lỗi khi gửi thông báo media: ${err?.message || err}`,
        );
      }
    }

    return createdMedia;
  }

  async getCoupleWorkspaceMedia(coupleId: string, limit = 120) {
    const safeLimit = Math.min(Math.max(1, limit), 300);

    const items = await this.prisma.coupleMedia.findMany({
      where: { coupleId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: safeLimit,
      include: {
        comments: {
          orderBy: { createdAt: 'asc' },
          take: 50,
          include: {
            sender: { select: { id: true, fullName: true } },
          },
        },
      },
    });

    const albumMedia = items.filter((item) => item.category === 'ALBUM_MEDIA');
    const locketSnaps = items.filter((item) => item.category === 'LOCKET_SNAP');
    const timeCapsules = items.filter(
      (item) => item.category === 'TIME_CAPSULE',
    );

    return {
      albumMedia,
      locketSnaps,
      timeCapsules,
      syncedAt: new Date().toISOString(),
    };
  }

  async getMediaComments(coupleId: string, mediaId: string) {
    const target = await this.prisma.coupleMedia.findFirst({
      where: { id: mediaId, coupleId },
      select: { id: true },
    });
    if (!target) {
      throw new NotFoundException('Không tìm thấy khoảnh khắc này trên Cloud.');
    }

    const comments = await this.prisma.mediaComment.findMany({
      where: { mediaId, coupleId },
      orderBy: { createdAt: 'asc' },
      take: 200,
      include: {
        sender: { select: { id: true, fullName: true } },
      },
    });

    return { comments };
  }

  async addMediaComment(
    coupleId: string,
    senderId: string,
    mediaId: string,
    rawContent: string,
  ) {
    const content = typeof rawContent === 'string' ? rawContent.trim() : '';
    if (!content) {
      throw new BadRequestException('Nội dung bình luận không được để trống.');
    }

    const target = await this.prisma.coupleMedia.findFirst({
      where: { id: mediaId, coupleId },
      select: { id: true },
    });
    if (!target) {
      throw new NotFoundException('Không tìm thấy khoảnh khắc này trên Cloud.');
    }

    const comment = await this.prisma.mediaComment.create({
      data: {
        coupleId,
        mediaId,
        senderId,
        content: content.slice(0, 500),
      },
      include: {
        sender: { select: { id: true, fullName: true } },
      },
    });

    try {
      const { partnerId, senderName } = await this.resolvePartnerAndSenderName(
        coupleId,
        senderId,
      );
      if (partnerId) {
        await this.webPushService.sendToUser(partnerId, {
          title: `${senderName} vừa bình luận ảnh Locket 💬`,
          body: content.slice(0, 100),
          url: '/',
        });
      }
    } catch (err: any) {
      this.logger.error(
        `[CommentPush] Lỗi khi gửi thông báo bình luận: ${err?.message || err}`,
      );
    }

    return comment;
  }

  async reactToMedia(
    coupleId: string,
    userId: string,
    mediaId: string,
    emoji: string,
  ) {
    const cleanEmoji = typeof emoji === 'string' ? emoji.trim() : '';
    if (!cleanEmoji || cleanEmoji.length > MediaService.MAX_EMOJI_LENGTH) {
      throw new BadRequestException('Cảm xúc không hợp lệ.');
    }

    return this.runInReactionQueue(mediaId, async () => {
      const target = await this.prisma.coupleMedia.findFirst({
        where: { id: mediaId, coupleId },
      });
      if (!target) {
        throw new NotFoundException(
          'Không tìm thấy khoảnh khắc này trên Cloud.',
        );
      }

      const currentReactions = Array.isArray(target.reactions)
        ? (target.reactions as Array<Record<string, any>>)
        : [];

      const nextReactions = [
        ...currentReactions,
        {
          id: `${userId}_${Date.now()}_${randomUUID().slice(0, 8)}`,
          userId,
          emoji: cleanEmoji,
          createdAt: new Date().toISOString(),
        },
      ].slice(-MediaService.MAX_REACTIONS_PER_MEDIA);

      return this.prisma.coupleMedia.update({
        where: { id: mediaId },
        data: { reactions: nextReactions },
      });
    });
  }

  private async runInReactionQueue<T>(
    key: string,
    task: () => Promise<T>,
  ): Promise<T> {
    const previous = this.reactionQueues.get(key) ?? Promise.resolve();
    const run = previous.catch(() => undefined).then(task);
    const tail = run.catch(() => undefined);
    this.reactionQueues.set(key, tail);
    try {
      return await run;
    } finally {
      if (this.reactionQueues.get(key) === tail) {
        this.reactionQueues.delete(key);
      }
    }
  }

  async deleteMedia(coupleId: string, mediaId: string) {
    const target = await this.prisma.coupleMedia.findFirst({
      where: { id: mediaId, coupleId },
    });

    if (!target) {
      throw new BadRequestException('Tệp không tồn tại hoặc đã bị xóa.');
    }

    if (target.fileKey) {
      await this.s3Client
        .send(
          new DeleteObjectCommand({
            Bucket: this.bucketName,
            Key: target.fileKey,
          }),
        )
        .catch(() => null);
    }

    if (target.thumbnailUrl) {
      const thumbRecords = await this.prisma.coupleMedia.findMany({
        where: {
          coupleId,
          remoteUrl: target.thumbnailUrl,
          caption: 'thumbnail',
        },
      });

      for (const thumb of thumbRecords) {
        if (thumb.fileKey) {
          await this.s3Client
            .send(
              new DeleteObjectCommand({
                Bucket: this.bucketName,
                Key: thumb.fileKey,
              }),
            )
            .catch(() => null);
        }
      }

      if (thumbRecords.length > 0) {
        await this.prisma.coupleMedia
          .deleteMany({
            where: { id: { in: thumbRecords.map((t) => t.id) } },
          })
          .catch(() => null);
      }
    }

    await this.prisma.$transaction([
      this.prisma.post.deleteMany({
        where: {
          coupleId,
          mediaUrls: { has: target.remoteUrl },
        },
      }),
      this.prisma.coupleMedia.delete({
        where: { id: target.id },
      }),
    ]);

    return { deleted: true, id: target.id };
  }
}
