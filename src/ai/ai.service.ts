import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { GenerateReminderDto } from './ai.controller';

@Injectable()
export class AiService {
  private readonly logger = new Logger(AiService.name);
  private readonly defaultModel = 'gemini-3.1-flash-lite';
  private readonly fallbackModels = [
    'gemini-3.1-flash-lite',
    'gemini-3.5-flash',
    'gemini-3.5-flash-lite',
  ];

  constructor(private readonly configService: ConfigService) {}

  async generateReminder(dto: GenerateReminderDto): Promise<{ message: string }> {
    const title = dto.title?.trim() || 'kỷ niệm đặc biệt';
    const partnerName = dto.partnerName?.trim() || 'Người thương';
    const daysCount =
      typeof dto.daysUntilEvent === 'number' && Number.isFinite(dto.daysUntilEvent)
        ? dto.daysUntilEvent
        : 1;
    const tone = dto.tone || 'FUNNY';

    const promptText =
      dto.prompt?.trim() ||
      `Viết 1 câu nhắc nhở ngắn gọn (dưới 28 từ, không dùng dấu ngoặc kép, tối đa 1 emoji, không xưng là AI) về dịp "${title}" (còn ${daysCount} ngày) dành cho cặp đôi với "${partnerName}".`;

    const apiKey = (
      this.configService.get<string>('GEMINI_API_KEY') ||
      this.configService.get<string>('GOOGLE_AI_API_KEY') ||
      process.env.GEMINI_API_KEY ||
      process.env.GOOGLE_AI_API_KEY ||
      ''
    ).trim();

    const envModel = (
      this.configService.get<string>('GEMINI_MODEL') ||
      process.env.GEMINI_MODEL ||
      ''
    )
      .trim()
      .replace(/^models\//i, '');

    // 1. Gọi Google Gemini API nếu đã cấu hình GEMINI_API_KEY
    if (!apiKey) {
      this.logger.warn('Chưa cấu hình GEMINI_API_KEY — đang dùng câu nhắc mẫu.');
    } else {
      const candidates = Array.from(
        new Set([envModel, this.defaultModel, ...this.fallbackModels].filter(Boolean)),
      );

      for (const model of candidates) {
        const aiText = await this.callGemini(apiKey, model, promptText);
        if (aiText) {
          this.logger.log(`Gemini OK (${model})`);
          return { message: aiText };
        }
      }

      this.logger.warn('Tất cả model Gemini đều lỗi/timeout — chuyển sang câu nhắc mẫu.');
    }

    // 2. Fallback thông minh ngay trên Server (luôn trả về 200 OK để không báo lỗi đỏ)
    const timeText =
      daysCount === 0
        ? `Hôm nay là ${title}`
        : daysCount === 1
          ? `Ngày mai là ${title}`
          : `Còn ${daysCount} ngày nữa đến ${title}`;

    const pool: Record<string, string[]> = {
      FUNNY: [
        `${timeText}, nhớ lên lịch hẹn trước với ${partnerName} kẻo quên nhé!`,
        `${timeText} rồi, chuẩn bị trà sữa hoặc món ngon cho ${partnerName} thôi nào.`,
      ],
      GIFT_HINT: [
        `${timeText}. Chuẩn bị một món quà nhỏ bất ngờ cho ${partnerName} nhé!`,
        `${timeText}, đừng quên chọn sẵn quà hoặc đồ uống ${partnerName} yêu thích nha.`,
      ],
      ROMANTIC: [
        `${timeText}. Dành một buổi tối thật ấm áp và trọn vẹn bên ${partnerName} nhé.`,
        `${timeText}, nhớ gửi một lời chúc thật ngọt ngào đến ${partnerName}.`,
      ],
      SASSY: [
        `${timeText}. Quên lịch này là tốn một phiếu hẹn đền bù cho ${partnerName} đấy nha!`,
        `${timeText}, nhớ chốt kèo đi chơi sớm với ${partnerName} nhé.`,
      ],
    };

    const selectedList = pool[tone] || pool.FUNNY;
    const seed = Math.abs(new Date().getDate() + daysCount) % selectedList.length;

    return {
      message: selectedList[seed],
    };
  }

  private async callGemini(
    apiKey: string,
    model: string,
    promptText: string,
  ): Promise<string | null> {
    const skipThinking =
      model === 'gemini-3.5-flash-lite' || model === 'gemini-flash-lite-latest';

    const first = await this.sendGenerate(apiKey, model, promptText, !skipThinking);
    if (first.text) return first.text;

    // Nếu model không hỗ trợ thinkingConfig (HTTP 400) thì thử lại không gửi trường này
    if (first.status === 400 && !skipThinking) {
      const retry = await this.sendGenerate(apiKey, model, promptText, false);
      return retry.text;
    }

    return null;
  }

  private async sendGenerate(
    apiKey: string,
    model: string,
    promptText: string,
    disableThinking: boolean,
  ): Promise<{ text: string | null; status: number }> {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      model,
    )}:generateContent?key=${encodeURIComponent(apiKey)}`;

    const generationConfig = disableThinking
      ? {
          temperature: 0.8,
          maxOutputTokens: 256,
          thinkingConfig: { thinkingBudget: 0 },
        }
      : {
          temperature: 0.8,
          maxOutputTokens: 256,
        };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: promptText }] }],
          generationConfig,
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const errBody = await response.text().catch(() => '');
        this.logger.warn(
          `Gemini ${model} trả HTTP ${response.status}: ${errBody.replace(/\s+/g, ' ').slice(0, 180)}`,
        );
        return { text: null, status: response.status };
      }

      const data: any = await response.json();
      const parts: Array<{ text?: string; thought?: boolean }> =
        data?.candidates?.[0]?.content?.parts ?? [];
      const rawText =
        parts.find((p) => typeof p.text === 'string' && p.text.trim() && !p.thought)?.text ??
        parts.find((p) => typeof p.text === 'string' && p.text.trim())?.text;

      if (!rawText) {
        this.logger.warn(`Gemini ${model} trả về nội dung rỗng.`);
        return { text: null, status: response.status };
      }

      return {
        text: rawText.replace(/^["']|["']$/g, '').trim(),
        status: response.status,
      };
    } catch (err: any) {
      const reason = err?.name === 'AbortError' ? 'Timeout sau 8s' : err?.message || 'Lỗi mạng';
      this.logger.warn(`Gemini ${model} lỗi: ${reason}`);
      return { text: null, status: 0 };
    } finally {
      clearTimeout(timer);
    }
  }
}