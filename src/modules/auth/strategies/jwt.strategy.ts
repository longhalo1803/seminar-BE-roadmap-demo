import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { ErrorCode } from '../../../common/constants/error-codes.enum.js';
import type { AuthenticatedUser } from '../../../common/decorators/current-user.decorator.js';
import { AppException } from '../../../common/exceptions/app.exception.js';
import { PrismaService } from '../../../database/prisma.service.js';

interface AccessTokenPayload {
  sub: number;
  email: string;
  role: string;
}

/**
 * Chiến lược giải mã và kiểm tra chữ ký Access Token (Bearer JWT).
 * Mỗi request đều đối chiếu lại user trong DB để nếu tài khoản bị đổi role hoặc bị xóa,
 * thay đổi có hiệu lực ngay lập tức thay vì phải đợi token hết hạn.
 */
@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy, 'jwt') {
  constructor(
    configService: ConfigService,
    private readonly prisma: PrismaService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: configService.getOrThrow<string>('jwt.accessSecret'),
    });
  }

  async validate(payload: AccessTokenPayload): Promise<AuthenticatedUser> {
    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
      select: { id: true, email: true, role: true },
    });

    if (!user) {
      throw new AppException(
        ErrorCode.AUTH_TOKEN_INVALID,
        'Tài khoản không còn tồn tại',
        HttpStatus.UNAUTHORIZED,
      );
    }

    return {
      sub: user.id,
      email: user.email,
      role: user.role,
    };
  }
}
