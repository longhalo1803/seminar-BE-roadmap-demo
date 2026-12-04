import { HttpStatus, Injectable } from '@nestjs/common';
import { ErrorCode } from './common/constants/error-codes.enum.js';
import { AppException } from './common/exceptions/app.exception.js';
import { PrismaService } from './database/prisma.service.js';
import { RedisService } from './redis/redis.service.js';

export interface HealthStatus {
  status: 'ok';
  postgres: 'up';
  redis: 'up';
}

/**
 * Xử lý kiểm tra trạng thái sống của các hạ tầng cốt lõi (PostgreSQL và Redis).
 */
@Injectable()
export class AppService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redisService: RedisService,
  ) {}

  async checkHealth(): Promise<HealthStatus> {
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      const pong = await this.redisService.ping();

      if (pong !== 'PONG') {
        throw new Error('Redis did not reply PONG');
      }

      return {
        status: 'ok',
        postgres: 'up',
        redis: 'up',
      };
    } catch {
      throw new AppException(
        ErrorCode.INTERNAL_SERVER_ERROR,
        'Hệ thống chưa sẵn sàng (PostgreSQL hoặc Redis mất kết nối)',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
  }
}
