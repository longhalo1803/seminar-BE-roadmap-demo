import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Redis } from 'ioredis';
import { buildRedisConnectionOptions } from '../config/configuration.js';

/**
 * Quản lý kết nối Redis dùng chung cho tầng Cache-Aside.
 * Các thao tác đọc/ghi cache đều bọc try/catch để nếu Redis gặp sự cố tạm thời,
 * hệ thống vẫn tự chuyển sang đọc DB (Graceful Degradation) thay vì trả lỗi 500.
 */
@Injectable()
export class RedisService implements OnModuleDestroy {
  private readonly logger = new Logger(RedisService.name);
  private readonly client: Redis;

  constructor(configService: ConfigService) {
    const connectionOptions = buildRedisConnectionOptions(configService);

    this.client = new Redis({
      ...connectionOptions,
      maxRetriesPerRequest: 3,
    });

    this.client.on('connect', () => {
      this.logger.log(
        `Connected to Redis (${connectionOptions.host}:${connectionOptions.port})`,
      );
    });

    this.client.on('error', (error: Error) => {
      // Bắt sự kiện error để Node.js không bị crash khi Redis chập chờn
      this.logger.warn(`Redis error: ${error.message}`);
    });
  }

  getClient(): Redis {
    return this.client;
  }

  /**
   * Đọc dữ liệu JSON từ Redis theo key. Trả null nếu không có (Cache Miss) hoặc Redis lỗi.
   */
  async getJson<T>(key: string): Promise<T | null> {
    try {
      const raw = await this.client.get(key);
      if (!raw) return null;
      return JSON.parse(raw) as T;
    } catch (error) {
      this.logger.warn(
        `Redis getJson("${key}") failed: ${(error as Error).message}`,
      );
      return null;
    }
  }

  /**
   * Lưu dữ liệu JSON vào Redis kèm thời gian tự hết hạn (TTL tính bằng giây).
   */
  async setJson(
    key: string,
    value: unknown,
    ttlSeconds: number,
  ): Promise<void> {
    try {
      await this.client.set(key, JSON.stringify(value), 'EX', ttlSeconds);
    } catch (error) {
      this.logger.warn(
        `Redis setJson("${key}") failed: ${(error as Error).message}`,
      );
    }
  }

  /**
   * Xóa key cache ngay khi dữ liệu gốc trong DB thay đổi (Cache Invalidation).
   */
  async del(key: string): Promise<void> {
    try {
      await this.client.del(key);
    } catch (error) {
      this.logger.warn(
        `Redis del("${key}") failed: ${(error as Error).message}`,
      );
    }
  }

  /**
   * Dùng cho endpoint GET /api/v1/health kiểm tra Redis còn sống.
   */
  async ping(): Promise<string> {
    return this.client.ping();
  }

  async onModuleDestroy(): Promise<void> {
    await this.client.quit();
    this.logger.log('Disconnected from Redis');
  }
}
