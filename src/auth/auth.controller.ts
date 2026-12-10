// src/auth/auth.controller.ts
import {
  Body,
  Controller,
  Delete,
  Headers,
  HttpCode,
  HttpStatus,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthService } from './auth.service';
import {
  ChangePasswordDto,
  CheckEmailDto,
  ForgotPasswordDto,
  LoginDto,
  RefreshTokenDto,
  RegisterDto,
  ResetPasswordWithOtpDto,
  UpdateMeDto,
} from './dto/auth.dto';
import { JwtAuthGuard } from './guards/jwt-auth.guard';

@Controller('api/v1/auth')
export class AuthController {
  private readonly idempotencyCache = new Map<
    string,
    { expiresAt: number; promise: Promise<any> }
  >();

  constructor(private readonly authService: AuthService) {}

  private executeWithIdempotency<T>(
    idempotencyKey: string | undefined,
    action: () => Promise<T>,
  ): Promise<T> {
    if (!idempotencyKey) {
      return action();
    }

    const now = Date.now();
    for (const [key, entry] of this.idempotencyCache.entries()) {
      if (entry.expiresAt <= now) {
        this.idempotencyCache.delete(key);
      }
    }

    const existing = this.idempotencyCache.get(idempotencyKey);
    if (existing && existing.expiresAt > now) {
      return existing.promise;
    }

    const promise = action().catch((err) => {
      this.idempotencyCache.delete(idempotencyKey);
      throw err;
    });

    this.idempotencyCache.set(idempotencyKey, {
      expiresAt: now + 30_000,
      promise,
    });

    return promise;
  }

  @Post('register')
  register(
    @Body() dto: RegisterDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.executeWithIdempotency(idempotencyKey, () =>
      this.authService.register(dto),
    );
  }

  @HttpCode(HttpStatus.OK)
  @Post('login')
  login(
    @Body() dto: LoginDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.executeWithIdempotency(idempotencyKey, () =>
      this.authService.login(dto),
    );
  }

  @HttpCode(HttpStatus.OK)
  @Post('check-email')
  checkEmail(@Body() dto: CheckEmailDto) {
    return this.authService.checkEmailAvailability(dto.email);
  }

  @HttpCode(HttpStatus.OK)
  @Post('refresh')
  refresh(@Body() dto: RefreshTokenDto) {
    return this.authService.refreshTokens(dto.refreshToken);
  }

  @HttpCode(HttpStatus.OK)
  @Post('forgot-password')
  forgotPassword(@Body() dto: ForgotPasswordDto) {
    return this.authService.forgotPassword(dto.email);
  }

  @HttpCode(HttpStatus.OK)
  @Post('reset-password')
  resetPassword(@Body() dto: ResetPasswordWithOtpDto) {
    return this.authService.resetPasswordWithOtp(
      dto.email,
      dto.otp,
      dto.newPassword,
    );
  }

  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @Patch('change-password')
  changePassword(@Req() req: any, @Body() dto: ChangePasswordDto) {
    const userId = req.user?.id || req.user?.sub;
    return this.authService.changePassword(
      userId,
      dto.currentPassword,
      dto.newPassword,
    );
  }

  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @Patch('me')
  updateMe(@Req() req: any, @Body() dto: UpdateMeDto) {
    const userId = req.user?.id || req.user?.sub;
    return this.authService.updateMe(userId, dto.fullName);
  }

  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @Delete('me')
  deleteAccount(@Req() req: any) {
    const userId = req.user?.id || req.user?.sub;
    return this.authService.deleteAccount(userId);
  }
}
