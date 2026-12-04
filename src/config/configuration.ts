import type { ConfigService } from '@nestjs/config';

/**
 * Tự ghép chuỗi kết nối PostgreSQL từ các biến rời (DATABASE_HOST/PORT/USERNAME/PASSWORD/NAME)
 * để tránh lỗi ký tự đặc biệt trong mật khẩu và dễ đổi host giữa dev local vs Docker.
 * Nếu chưa đủ biến rời thì dùng lại DATABASE_URL.
 */
function resolveDatabaseUrl(): string {
  const host = process.env.DATABASE_HOST;
  const port = process.env.DATABASE_PORT ?? '5432';
  const username = process.env.DATABASE_USERNAME;
  const password = process.env.DATABASE_PASSWORD;
  const database = process.env.DATABASE_NAME;

  if (host && username && password && database) {
    return `postgresql://${encodeURIComponent(username)}:${encodeURIComponent(password)}@${host}:${port}/${encodeURIComponent(database)}?schema=public`;
  }

  return process.env.DATABASE_URL ?? '';
}

/**
 * Gom nhóm biến môi trường thành cấu trúc gọn gàng có kiểu dữ liệu rõ ràng
 * để các Service đọc qua ConfigService (ví dụ: configService.get('redis.host')).
 */
const configuration = () => {
  const redisPassword = process.env.REDIS_PASSWORD?.trim();

  return {
    app: {
      nodeEnv: process.env.NODE_ENV ?? 'development',
      port: Number(process.env.APP_PORT ?? 3000),
      corsOrigin: process.env.APP_CORS_ORIGIN,
      exportDir: process.env.EXPORT_DIR ?? './exports',
    },
    database: {
      host: process.env.DATABASE_HOST ?? 'localhost',
      port: Number(process.env.DATABASE_PORT ?? 5432),
      username: process.env.DATABASE_USERNAME ?? 'taskflow',
      name: process.env.DATABASE_NAME ?? 'taskflow_db',
      url: resolveDatabaseUrl(),
      // Phải so sánh trực tiếp === 'true' vì trong JS, Boolean('false') vẫn là true
      logQueries: process.env.DB_LOG_QUERIES === 'true',
    },
    redis: {
      host: process.env.REDIS_HOST ?? 'localhost',
      port: Number(process.env.REDIS_PORT ?? 6379),
      password: redisPassword ? redisPassword : undefined,
    },
    jwt: {
      accessSecret: process.env.JWT_ACCESS_SECRET ?? '',
      accessExpiresIn: process.env.JWT_ACCESS_EXPIRES_IN ?? '15m',
      refreshSecret: process.env.JWT_REFRESH_SECRET ?? '',
      refreshExpiresIn: process.env.JWT_REFRESH_EXPIRES_IN ?? '7d',
    },
  };
};

/**
 * Tạo cấu hình kết nối Redis dùng chung cho ioredis và BullMQ.
 * Chỉ đính kèm trường password khi REDIS_PASSWORD khác rỗng.
 */
export function buildRedisConnectionOptions(configService: ConfigService): {
  host: string;
  port: number;
  password?: string;
} {
  const host = configService.get<string>('redis.host') ?? 'localhost';
  const port = configService.get<number>('redis.port') ?? 6379;
  const password = configService.get<string>('redis.password')?.trim();

  return {
    host,
    port,
    ...(password ? { password } : {}),
  };
}

export type AppConfig = ReturnType<typeof configuration>;
export default configuration;
