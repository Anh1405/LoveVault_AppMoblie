// src/notifications/web-push.service.ts
import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import * as webpush from 'web-push';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class WebPushService implements OnModuleInit {
  private readonly logger = new Logger(WebPushService.name);

  constructor(private readonly prisma: PrismaService) {}

  onModuleInit() {
    const publicKey = process.env.VAPID_PUBLIC_KEY;
    const privateKey = process.env.VAPID_PRIVATE_KEY;
    if (publicKey && privateKey) {
      webpush.setVapidDetails('mailto:support@lovevault.app', publicKey, privateKey);
    }
  }

  async saveSubscription(userId: string, subscription: any) {
    await this.prisma.user.update({
      where: { id: userId },
      data: { pushSubscription: subscription },
    });
    return { ok: true };
  }

  async sendToUser(
    targetUserId: string,
    payload: { title: string; body: string; url?: string },
  ) {
    const user = await this.prisma.user.findUnique({
      where: { id: targetUserId },
      select: { pushSubscription: true },
    });

    if (!user?.pushSubscription) return;

    try {
      await webpush.sendNotification(
        user.pushSubscription as unknown as webpush.PushSubscription,
        JSON.stringify(payload),
        {
          TTL: 86400, // Giữ thông báo tối đa 24h nếu máy kia tạm mất mạng
          urgency: 'high', // Ép Apple/Google đánh thức màn hình khóa báo ngay lập tức
        },
      );
    } catch (err: any) {
      // Token hết hạn hoặc người dùng đã tắt quyền thông báo -> xóa khỏi DB
      if (err?.statusCode === 404 || err?.statusCode === 410) {
        await this.prisma.user.update({
          where: { id: targetUserId },
          data: { pushSubscription: null },
        });
      } else {
        this.logger.warn(`Gửi Web Push thất bại: ${err?.message}`);
      }
    }
  }
}