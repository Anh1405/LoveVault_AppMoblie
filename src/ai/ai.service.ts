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

  private readonly giftAngles = [
    'một món đồ dùng hằng ngày nhỏ xinh và thiết thực (bình giữ nhiệt, cốc sứ, đèn ngủ mini, ốp lưng)',
    'một trải nghiệm hoặc buổi hẹn cùng nhau (workshop làm gốm/vẽ tranh, xem phim suất tối, dã ngoại chiều)',
    'món ăn ngon, bánh ngọt hoặc đồ uống khác với trà sữa thông thường',
    'món quà kỷ niệm mang dấu ấn riêng (khung ảnh in chung, album mini, móc khóa khắc tên, thư tay)',
    'quà chăm sóc bản thân hoặc mùi hương dễ chịu (nến thơm, tinh dầu, son dưỡng, sữa tắm hương dịu)',
    'hoa tươi nhỏ gọn hoặc cây để bàn dễ chăm (cúc họa mi, hướng dương, sen đá)',
    'một phụ kiện thời trang đơn giản (kẹp tóc, khăn choàng, ví mini, tất họa tiết đôi)',
    'một bữa tối tự nấu hoặc đặt món ấm cúng tại nhà',
  ];

  constructor(private readonly configService: ConfigService) {}

  async generateReminder(
    dto: GenerateReminderDto,
  ): Promise<{ message: string }> {
    const title = dto.title?.trim() || 'kỷ niệm đặc biệt';
    const partnerName = dto.partnerName?.trim() || 'Người thương';
    const category = (dto.category?.trim() || 'ANNIVERSARY').toUpperCase();
    const daysCount =
      typeof dto.daysUntilEvent === 'number' &&
      Number.isFinite(dto.daysUntilEvent)
        ? Math.max(0, Math.round(dto.daysUntilEvent))
        : 1;
    const isOwnBirthday = Boolean(dto.isOwnBirthday);
    const tone = (
      dto.tone?.trim() ||
      (category === 'BIRTHDAY' && !isOwnBirthday ? 'GIFT_HINT' : 'FUNNY')
    ).toUpperCase();

    const includeGiftIdea =
      !isOwnBirthday &&
      (Boolean(dto.includeGiftIdea) ||
        tone === 'GIFT_HINT' ||
        (category === 'BIRTHDAY' && daysCount <= 30));

    const avoidMessages = Array.isArray(dto.avoidMessages)
      ? dto.avoidMessages
          .map((m) => (typeof m === 'string' ? m.trim() : ''))
          .filter(Boolean)
          .slice(0, 6)
      : [];

    const promptText =
      dto.prompt?.trim() ||
      this.buildPrompt({
        title,
        partnerName,
        category,
        daysCount,
        tone,
        includeGiftIdea,
        isOwnBirthday,
        avoidMessages,
      });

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

    if (!apiKey) {
      this.logger.warn(
        'Chưa cấu hình GEMINI_API_KEY — đang dùng câu nhắc mẫu.',
      );
    } else {
      const candidates = Array.from(
        new Set(
          [envModel, this.defaultModel, ...this.fallbackModels].filter(Boolean),
        ),
      );

      for (const model of candidates) {
        const aiText = await this.callGemini(apiKey, model, promptText);
        if (aiText) {
          this.logger.log(`Gemini OK (${model})`);
          return { message: aiText };
        }
      }

      this.logger.warn(
        'Tất cả model Gemini đều lỗi/timeout — chuyển sang câu nhắc mẫu.',
      );
    }

    return {
      message: this.buildFallbackMessage({
        title,
        partnerName,
        daysCount,
        tone,
        includeGiftIdea,
        isOwnBirthday,
        avoidMessages,
      }),
    };
  }

  private buildPrompt(params: {
    title: string;
    partnerName: string;
    category: string;
    daysCount: number;
    tone: string;
    includeGiftIdea: boolean;
    isOwnBirthday: boolean;
    avoidMessages: string[];
  }): string {
    const {
      title,
      partnerName,
      category,
      daysCount,
      tone,
      includeGiftIdea,
      isOwnBirthday,
      avoidMessages,
    } = params;

    const categoryLabel =
      category === 'BIRTHDAY'
        ? 'sinh nhật'
        : category === 'DATE_PLAN'
          ? 'buổi hẹn đi chơi'
          : 'kỷ niệm';

    const timePhrase =
      daysCount === 0
        ? 'hôm nay'
        : daysCount === 1
          ? 'ngày mai'
          : `còn ${daysCount} ngày nữa`;

    const toneRules: Record<string, string> = {
      FUNNY: 'Giọng hài hước, lầy lội nhẹ nhàng và gần gũi.',
      GIFT_HINT: 'Tập trung gợi ý khéo một món quà hoặc bất ngờ tinh tế.',
      ROMANTIC: 'Giọng ấm áp, tinh tế và lãng mạn.',
      SASSY: 'Giọng trêu ghẹo đáng yêu, nhắc khéo kẻo bị giận.',
    };
    const toneInstruction = toneRules[tone] || toneRules.FUNNY;

    const avoidPart =
      avoidMessages.length > 0
        ? `Không lặp lại ý, cách diễn đạt hoặc món quà trong các câu trước: ${avoidMessages
            .map((m, i) => `(${i + 1}) ${m}`)
            .join(' | ')}.`
        : '';

    if (isOwnBirthday) {
      return `Viết 1 câu nhắc nhở ngắn gọn (dưới 32 từ, không dùng dấu ngoặc kép, tối đa 1 emoji, không xưng là AI) cho chính chủ nhân về "${title}" (${timePhrase}). ${toneInstruction} Nhắc vui kiểu tự thưởng cho bản thân một điều dễ thương, không nhắc phải mua quà cho người khác. ${avoidPart}`
        .replace(/\s+/g, ' ')
        .trim();
    }

    const randomGiftAngle =
      this.giftAngles[Math.floor(Math.random() * this.giftAngles.length)];

    const giftInstruction = includeGiftIdea
      ? `Bắt buộc gợi ý CỤ THỂ 1 món quà hoặc trải nghiệm thuộc nhóm: ${randomGiftAngle}. Tránh nói chung chung như "một món quà nhỏ" hay chỉ nhắc mỗi "trà sữa".`
      : 'Chỉ nhắc sắp xếp thời gian và tâm trạng thật tốt cho dịp này.';

    return `Viết 1 câu nhắc nhở ngắn gọn (dưới 38 từ, không dùng dấu ngoặc kép, tối đa 1 emoji, không xưng là AI) về dịp ${categoryLabel} "${title}" (${timePhrase}) dành cho cặp đôi với "${partnerName}". ${toneInstruction} ${giftInstruction} ${avoidPart}`
      .replace(/\s+/g, ' ')
      .trim();
  }

  private buildFallbackMessage(params: {
    title: string;
    partnerName: string;
    daysCount: number;
    tone: string;
    includeGiftIdea: boolean;
    isOwnBirthday: boolean;
    avoidMessages: string[];
  }): string {
    const {
      title,
      partnerName,
      daysCount,
      tone,
      includeGiftIdea,
      isOwnBirthday,
      avoidMessages,
    } = params;

    const timeText =
      daysCount === 0
        ? `Hôm nay là ${title}`
        : daysCount === 1
          ? `Ngày mai là ${title}`
          : `Còn ${daysCount} ngày nữa đến ${title}`;

    let pool: string[];

    if (isOwnBirthday) {
      pool = [
        `${timeText}, nhớ tự thưởng cho mình một chiếc bánh nhỏ hoặc món đồ yêu thích nhé!`,
        `${timeText} rồi, lên lịch nghỉ ngơi thoải mái và ăn một bữa thật ngon nha.`,
        `${timeText}, chuẩn bị đón tuổi mới thật vui và chiều chuộng bản thân một chút nhé!`,
      ];
    } else if (includeGiftIdea) {
      pool = [
        `${timeText}, thử tặng ${partnerName} một hũ nến thơm dịu nhẹ hoặc tinh dầu thư giãn nhé!`,
        `${timeText} rồi, đặt một buổi workshop làm gốm hoặc vẽ tranh cùng ${partnerName} đi nào.`,
        `${timeText}, một chiếc khung ảnh in kỷ niệm kèm tấm thiệp viết tay sẽ làm ${partnerName} mê lắm đó.`,
        `${timeText}, tặng ${partnerName} một chậu cây nhỏ để bàn hoặc bó cúc họa mi tươi xinh nha.`,
        `${timeText}, thử chuẩn bị một chiếc cốc sứ xinh hoặc bình giữ nhiệt cho ${partnerName} dùng mỗi ngày nhé.`,
        `${timeText}, một bữa tối tự nấu ấm cúng kèm bánh ngọt nhỏ cho ${partnerName} thì quá ghi điểm rồi.`,
        `${timeText}, thử rủ ${partnerName} đi xem phim suất tối rồi ghé tiệm tráng miệng mới nhé.`,
        `${timeText}, một món phụ kiện nhỏ như kẹp tóc, khăn choàng hoặc móc khóa đôi rất hợp với ${partnerName} đó.`,
        `${timeText}, chọn sẵn một thỏi son dưỡng hoặc lọ nước hoa mini hợp gu ${partnerName} nha.`,
      ];
    } else {
      const tonePools: Record<string, string[]> = {
        FUNNY: [
          `${timeText}, nhớ lên lịch hẹn trước với ${partnerName} kẻo quên nhé!`,
          `${timeText} rồi, chốt ngay địa điểm ăn ngon cùng ${partnerName} thôi nào.`,
          `${timeText}, nhớ đánh dấu lịch và sạc đầy pin điện thoại để chụp ảnh cùng ${partnerName} nhé!`,
        ],
        ROMANTIC: [
          `${timeText}. Dành một buổi tối thật ấm áp và trọn vẹn bên ${partnerName} nhé.`,
          `${timeText}, nhớ gửi một lời chúc thật ngọt ngào đến ${partnerName}.`,
          `${timeText}, dành trọn sự lắng nghe và một cái ôm thật chặt cho ${partnerName} nha.`,
        ],
        SASSY: [
          `${timeText}. Quên lịch này là tốn một phiếu hẹn đền bù cho ${partnerName} đấy nha!`,
          `${timeText}, nhớ chốt kèo đi chơi sớm kẻo ${partnerName} giận ngược đó.`,
          `${timeText} rồi, đừng để sát giờ mới cuống cuồng lên lịch với ${partnerName} nhé!`,
        ],
      };
      pool = tonePools[tone] || tonePools.FUNNY;
    }

    const avoidSet = new Set(avoidMessages.map((m) => this.normalizeText(m)));
    const freshPool = pool.filter(
      (item) => !avoidSet.has(this.normalizeText(item)),
    );
    const finalPool = freshPool.length > 0 ? freshPool : pool;

    return finalPool[Math.floor(Math.random() * finalPool.length)];
  }

  private normalizeText(raw: string): string {
    return raw
      .toLowerCase()
      .replace(/[\u{1F300}-\u{1FAFF}\u2600-\u27BF\uFE00-\uFE0F\u200D]/gu, '')
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  private async callGemini(
    apiKey: string,
    model: string,
    promptText: string,
  ): Promise<string | null> {
    const skipThinking =
      model === 'gemini-3.5-flash-lite' || model === 'gemini-flash-lite-latest';

    const first = await this.sendGenerate(
      apiKey,
      model,
      promptText,
      !skipThinking,
    );
    if (first.text) return first.text;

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
          temperature: 0.95,
          maxOutputTokens: 300,
          thinkingConfig: { thinkingBudget: 0 },
        }
      : {
          temperature: 0.95,
          maxOutputTokens: 300,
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
        parts.find(
          (p) => typeof p.text === 'string' && p.text.trim() && !p.thought,
        )?.text ??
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
      const reason =
        err?.name === 'AbortError'
          ? 'Timeout sau 8s'
          : err?.message || 'Lỗi mạng';
      this.logger.warn(`Gemini ${model} lỗi: ${reason}`);
      return { text: null, status: 0 };
    } finally {
      clearTimeout(timer);
    }
  }
}
