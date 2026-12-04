import {
  ExecutionContext,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthGuard } from '@nestjs/passport';
import { ErrorCode } from '../constants/error-codes.enum.js';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator.js';
import { AppException } from '../exceptions/app.exception.js';

/**
 * Guard xác thực JWT chạy mặc định trên toàn bộ API (đăng ký làm APP_GUARD số 1).
 * Mọi route không gắn @Public() đều bắt buộc có header `Authorization: Bearer <token>`.
 */
@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {
  constructor(private readonly reflector: Reflector) {
    super();
  }

  canActivate(context: ExecutionContext) {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (isPublic) {
      return true;
    }

    return super.canActivate(context);
  }

  handleRequest<TUser = unknown>(
    err: unknown,
    user: TUser,
    info?: { name?: string },
  ): TUser {
    if (info?.name === 'TokenExpiredError') {
      throw new AppException(
        ErrorCode.AUTH_TOKEN_EXPIRED,
        'Access token đã hết hạn',
        HttpStatus.UNAUTHORIZED,
      );
    }

    if (err || !user) {
      throw new AppException(
        ErrorCode.AUTH_TOKEN_INVALID,
        'Thiếu hoặc sai Access token',
        HttpStatus.UNAUTHORIZED,
      );
    }

    return user;
  }
}
