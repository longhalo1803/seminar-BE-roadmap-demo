import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Role } from '@prisma/client';
import bcrypt from 'bcrypt';
import * as crypto from 'node:crypto';
import { ErrorCode } from '../../common/constants/error-codes.enum.js';
import { AppException } from '../../common/exceptions/app.exception.js';
import { PrismaService } from '../../database/prisma.service.js';
import type { LoginDto, RegisterDto } from './dto/auth.dto.js';

// Hash giả dùng để so sánh khi email không tồn tại -> thời gian phản hồi đồng đều,
// tránh kẻ tấn công dò xem email nào đã đăng ký trong hệ thống (Timing Attack).
const DUMMY_PASSWORD_HASH =
  '$2b$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy';

interface RefreshJwtPayload {
  sub: number;
  familyId: string;
  jti: string;
}

/**
 * Xử lý toàn bộ nghiệp vụ xác thực:
 * - Đăng ký (mặc định vai trò MEMBER, không cho tự gán role).
 * - Đăng nhập cấp cặp Access Token (15m) + Refresh Token (7d).
 * - Xoay vòng Refresh Token (Rotation) + Phát hiện dùng lại token cũ (Reuse Detection).
 * - Đăng xuất thu hồi toàn bộ chuỗi phiên đăng nhập (familyId).
 */
@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
  ) {}

  /**
   * Băm Refresh Token bằng SHA-256 (không dùng bcrypt vì bcrypt cắt cụt chuỗi > 72 byte
   * và sinh salt ngẫu nhiên nên không thể tìm trực tiếp qua Unique Index trong DB).
   */
  private hashToken(rawToken: string): string {
    return crypto.createHash('sha256').update(rawToken).digest('hex');
  }

  /**
   * Chuyển chuỗi thời hạn như '15m', '7d', '1h' sang mili-giây để lưu cột expires_at.
   */
  private parseDurationToMs(duration: string): number {
    const match = /^(\d+)([smhd])$/.exec(duration.trim());
    if (!match) return 7 * 24 * 60 * 60 * 1000;

    const value = Number(match[1]);
    const unit = match[2];
    const multipliers: Record<string, number> = {
      s: 1000,
      m: 60 * 1000,
      h: 60 * 60 * 1000,
      d: 24 * 60 * 60 * 1000,
    };
    return value * multipliers[unit];
  }

  private async signTokenPair(
    user: { id: number; email: string; role: Role },
    familyId: string,
  ): Promise<{ accessToken: string; refreshToken: string; refreshExpiresAt: Date }> {
    const accessSecret = this.configService.getOrThrow<string>('jwt.accessSecret');
    const accessExpiresIn =
      this.configService.get<string>('jwt.accessExpiresIn') ?? '15m';
    const refreshSecret =
      this.configService.getOrThrow<string>('jwt.refreshSecret');
    const refreshExpiresIn =
      this.configService.get<string>('jwt.refreshExpiresIn') ?? '7d';

    // Luôn gắn jti ngẫu nhiên vào Refresh Token để 2 lần refresh trong cùng 1 giây không bị trùng chuỗi JWT
    const [accessToken, refreshToken] = await Promise.all([
      this.jwtService.signAsync(
        { sub: user.id, email: user.email, role: user.role },
        { secret: accessSecret, expiresIn: accessExpiresIn as never },
      ),
      this.jwtService.signAsync(
        { sub: user.id, familyId, jti: crypto.randomUUID() },
        { secret: refreshSecret, expiresIn: refreshExpiresIn as never },
      ),
    ]);

    const refreshExpiresAt = new Date(
      Date.now() + this.parseDurationToMs(refreshExpiresIn),
    );

    return { accessToken, refreshToken, refreshExpiresAt };
  }

  async register(dto: RegisterDto) {
    const email = dto.email.toLowerCase();

    const existing = await this.prisma.user.findUnique({
      where: { email },
      select: { id: true },
    });

    if (existing) {
      throw new AppException(
        ErrorCode.RESOURCE_CONFLICT,
        'Email đã được sử dụng',
        HttpStatus.CONFLICT,
      );
    }

    const passwordHash = await bcrypt.hash(dto.password, 10);

    // Luôn cố định Role.MEMBER khi tự đăng ký để tránh leo thang đặc quyền
    const user = await this.prisma.user.create({
      data: {
        email,
        passwordHash,
        fullName: dto.fullName,
        role: Role.MEMBER,
      },
      select: {
        id: true,
        email: true,
        fullName: true,
        role: true,
        createdAt: true,
      },
    });

    return user;
  }

  async login(dto: LoginDto) {
    const email = dto.email.toLowerCase();

    const user = await this.prisma.user.findUnique({
      where: { email },
      select: {
        id: true,
        email: true,
        fullName: true,
        role: true,
        passwordHash: true,
      },
    });

    // Luôn chạy bcrypt.compare ngay cả khi không tìm thấy user để chống Timing Attack
    const isPasswordValid = await bcrypt.compare(
      dto.password,
      user?.passwordHash ?? DUMMY_PASSWORD_HASH,
    );

    if (!user || !isPasswordValid) {
      throw new AppException(
        ErrorCode.AUTH_INVALID_CREDENTIALS,
        'Email hoặc mật khẩu không chính xác',
        HttpStatus.UNAUTHORIZED,
      );
    }

    const familyId = crypto.randomUUID();
    const { accessToken, refreshToken, refreshExpiresAt } =
      await this.signTokenPair(user, familyId);

    await this.prisma.refreshToken.create({
      data: {
        userId: user.id,
        tokenHash: this.hashToken(refreshToken),
        familyId,
        expiresAt: refreshExpiresAt,
      },
    });

    return {
      accessToken,
      refreshToken,
      user: {
        id: user.id,
        email: user.email,
        fullName: user.fullName,
        role: user.role,
      },
    };
  }

  async refreshTokens(rawRefreshToken: string) {
    const refreshSecret =
      this.configService.getOrThrow<string>('jwt.refreshSecret');

    try {
      await this.jwtService.verifyAsync<RefreshJwtPayload>(rawRefreshToken, {
        secret: refreshSecret,
      });
    } catch (error) {
      const isExpired =
        error instanceof Error && error.name === 'TokenExpiredError';
      throw new AppException(
        isExpired ? ErrorCode.AUTH_TOKEN_EXPIRED : ErrorCode.AUTH_TOKEN_INVALID,
        isExpired
          ? 'Refresh token đã hết hạn'
          : 'Refresh token không hợp lệ',
        HttpStatus.UNAUTHORIZED,
      );
    }

    const tokenHash = this.hashToken(rawRefreshToken);

    // Thực hiện nhận quyền sở hữu token (isRevoked: false -> true) nguyên tử ngay trong Transaction
    // để ngăn chặn race condition khi 2 request gửi cùng 1 Refresh Token đồng thời.
    const outcome = await this.prisma.$transaction(async (tx) => {
      const now = new Date();
      const claimed = await tx.refreshToken.updateMany({
        where: {
          tokenHash,
          isRevoked: false,
          expiresAt: { gt: now },
        },
        data: { isRevoked: true },
      });

      if (claimed.count === 0) {
        const existing = await tx.refreshToken.findUnique({
          where: { tokenHash },
          select: { userId: true, isRevoked: true, expiresAt: true },
        });

        if (!existing) {
          return { status: 'invalid' as const };
        }

        if (existing.isRevoked) {
          return { status: 'reused' as const, userId: existing.userId };
        }

        return { status: 'expired' as const };
      }

      const existing = await tx.refreshToken.findUniqueOrThrow({
        where: { tokenHash },
        include: {
          user: {
            select: { id: true, email: true, fullName: true, role: true },
          },
        },
      });

      const { accessToken, refreshToken, refreshExpiresAt } =
        await this.signTokenPair(existing.user, existing.familyId);

      const created = await tx.refreshToken.create({
        data: {
          userId: existing.userId,
          tokenHash: this.hashToken(refreshToken),
          familyId: existing.familyId,
          expiresAt: refreshExpiresAt,
        },
      });

      await tx.refreshToken.update({
        where: { id: existing.id },
        data: { replacedByTokenId: created.id },
      });

      return { status: 'ok' as const, accessToken, refreshToken };
    });

    if (outcome.status === 'invalid') {
      throw new AppException(
        ErrorCode.AUTH_TOKEN_INVALID,
        'Refresh token không tồn tại trong hệ thống',
        HttpStatus.UNAUTHORIZED,
      );
    }

    if (outcome.status === 'expired') {
      throw new AppException(
        ErrorCode.AUTH_TOKEN_EXPIRED,
        'Refresh token đã hết hạn',
        HttpStatus.UNAUTHORIZED,
      );
    }

    // REUSE DETECTION: Nếu token đã bị thu hồi mà vẫn bị gửi lên -> nghi ngờ rò rỉ token.
    // Chạy ngoài transaction trên để đảm bảo lệnh thu hồi toàn bộ phiên được commit trước khi ném lỗi 401.
    if (outcome.status === 'reused') {
      this.logger.warn(
        `Phát hiện tái sử dụng Refresh Token cũ của userId=${outcome.userId}. Thu hồi toàn bộ phiên!`,
      );
      await this.prisma.refreshToken.updateMany({
        where: { userId: outcome.userId, isRevoked: false },
        data: { isRevoked: true },
      });

      throw new AppException(
        ErrorCode.AUTH_TOKEN_REUSE_DETECTED,
        'Phát hiện dùng lại token đã thu hồi. Toàn bộ phiên đăng nhập đã bị khóa, vui lòng đăng nhập lại.',
        HttpStatus.UNAUTHORIZED,
      );
    }

    return {
      accessToken: outcome.accessToken,
      refreshToken: outcome.refreshToken,
    };
  }

  async logout(userId: number, rawRefreshToken: string) {
    const tokenHash = this.hashToken(rawRefreshToken);
    const existing = await this.prisma.refreshToken.findFirst({
      where: { tokenHash, userId },
      select: { familyId: true },
    });

    if (existing) {
      await this.prisma.refreshToken.updateMany({
        where: { userId, familyId: existing.familyId, isRevoked: false },
        data: { isRevoked: true },
      });
    }

    return { message: 'Đăng xuất thành công' };
  }

  async getProfile(userId: number) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        fullName: true,
        role: true,
        createdAt: true,
      },
    });

    if (!user) {
      throw new AppException(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Không tìm thấy tài khoản',
        HttpStatus.NOT_FOUND,
      );
    }

    return user;
  }
}
