// src/app.controller.ts
import { Controller, Get } from '@nestjs/common';
import { PrismaService } from './prisma/prisma.service'; // chỉnh lại đường dẫn nếu khác
// import { Public } from './auth/decorators/public.decorator'; // mở comment nếu app dùng Global Guard

@Controller()
export class AppController {
  constructor(private readonly prisma: PrismaService) {}

  // @Public()
  @Get('health')
  async healthCheck() {
    await this.prisma.$queryRaw`SELECT 1`;
    return {
      status: 'ok',
      timestamp: new Date().toISOString(),
    };
  }
}