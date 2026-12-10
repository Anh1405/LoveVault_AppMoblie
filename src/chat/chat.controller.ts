// src/chat/chat.controller.ts
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CoupleTenantGuard } from '../common/guards/couple-tenant.guard';
import { PrismaService } from '../prisma/prisma.service';
import { WebPushService } from '../notifications/web-push.service';

@Controller('api/v1/chat')
@UseGuards(JwtAuthGuard, CoupleTenantGuard)
export class ChatController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly webPushService: WebPushService,
  ) {}

  @Get('messages')
  async getMessages(@Req() req: any, @Query('limit') limit?: string) {
    const coupleId: string = req.coupleId || req.user?.coupleId;
    const take = Math.min(Math.max(1, parseInt(limit || '60', 10) || 60), 150);

    const rows = await this.prisma.coupleMessage.findMany({
      where: { coupleId },
      orderBy: { createdAt: 'desc' },
      take,
      include: {
        sender: { select: { id: true, fullName: true } },
      },
    });

    return { messages: rows.reverse() };
  }

  @Post('messages')
  async sendMessage(
    @Req() req: any,
    @Body()
    body: {
      content?: string;
      replyMediaId?: string;
      replyMediaUrl?: string;
      replyCaption?: string;
    },
  ) {
    const coupleId: string = req.coupleId || req.user?.coupleId;
    const senderId: string = String(req.user?.id || req.user?.sub);
    const content =
      typeof body?.content === 'string' ? body.content.trim() : '';

    if (!content) {
      throw new BadRequestException('Nội dung tin nhắn không được để trống.');
    }

    const message = await this.prisma.coupleMessage.create({
      data: {
        coupleId,
        senderId,
        content: content.slice(0, 1000),
        replyMediaId: body?.replyMediaId || null,
        replyMediaUrl: body?.replyMediaUrl || null,
        replyCaption: body?.replyCaption?.slice(0, 200) || null,
      },
      include: {
        sender: { select: { id: true, fullName: true } },
      },
    });

    // Bắn thông báo Web Push cho người kia
    const [couple, fallbackPartner] = await Promise.all([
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
      fallbackPartner?.id;

    if (partnerId) {
      const settings = couple?.sharedSettings as Record<string, any> | null;
      const senderName =
        settings?.membersById?.[senderId]?.nickname ||
        message.sender?.fullName ||
        'Người ấy';

      void this.webPushService.sendToUser(partnerId, {
        title: `${senderName} vừa nhắn tin 💬`,
        body: body?.replyMediaUrl
          ? `Đã trả lời ảnh Locket: ${content.slice(0, 80)}`
          : content.slice(0, 100),
        url: '/',
      });
    }

    return message;
  }
}
