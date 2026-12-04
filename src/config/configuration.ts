import type { ConfigService } from '@nestjs/config';

/**
 * Tự ghép chuỗi kết nối PostgreSQL theo thứ tự ưu tiên:
 * 1. DATABASE_URL_POOLED (PgBouncer của Prisma Postgres trên Vercel Functions)
 * 2. Bộ biến rời DATABASE_HOST/PORT/USERNAME/PASSWORD/NAME (Docker Compose / local dev)
 * 3. DATABASE_URL (chuỗi kết nối trực tiếp)
 */
function resolveDatabaseUrl(): string {
  const pooledUrl = process.env.DATABASE_URL_POOLED?.trim();
  if (pooledUrl) {
    return pooledUrl;
  }

  const host = process.env.DATABASE_HOST;
  const port = process.env.DATABASE_PORT ?? '5432';
  const username = process.env.DATABASE_USERNAME;
  const password = process.env.DATABASE_PASSWORD;
  const database = process.env.DATABASE_NAME;

  if (host && username && password && database) {
    return `postgresql://${encodeURIComponent(username)}:${encodeURIComponent(password)}@${host}:${port}/${encodeURIComponent(database)}?schema=public`;
  }

  return process.env.DATABASE_URL?.trim() ?? '';
}

interface ParsedRedisConfig {
  host: string;
  port: number;
  username?: string;
  password?: string;
  tls: boolean;
}

/**
 * Hỗ trợ cả REDIS_URL / KV_URL (Upstash Redis trên Vercel Marketplace với rediss:// TLS)
 * lẫn bộ biến rời REDIS_HOST / REDIS_PORT / REDIS_PASSWORD (local / Docker).
 */
function resolveRedisConfig(): ParsedRedisConfig {
  const redisUrlRaw =
    process.env.REDIS_URL?.trim() || process.env.KV_URL?.trim();

  if (redisUrlRaw) {
    const parsed = new URL(redisUrlRaw);
    const username = parsed.username
      ? decodeURIComponent(parsed.username)
      : undefined;
    const password = parsed.password
      ? decodeURIComponent(parsed.password)
      : process.env.REDIS_PASSWORD?.trim() || undefined;
    const port = parsed.port ? Number(parsed.port) : 6379;
    const tls =
      parsed.protocol === 'rediss:' || process.env.REDIS_TLS === 'true';

    return {
      host: parsed.hostname,
      port,
      ...(username ? { username } : {}),
      ...(password ? { password } : {}),
      tls,
    };
  }

  const redisPassword = process.env.REDIS_PASSWORD?.trim();
  return {
    host: process.env.REDIS_HOST ?? 'localhost',
    port: Number(process.env.REDIS_PORT ?? 6379),
    ...(redisPassword ? { password: redisPassword } : {}),
    tls: process.env.REDIS_TLS === 'true',
  };
}

/**
 * Gom nhóm biến môi trường thành cấu trúc gọn gàng có kiểu dữ liệu rõ ràng
 * để các Service đọc qua ConfigService (ví dụ: configService.get('redis.host')).
 */
const configuration = () => {
  const redis = resolveRedisConfig();

  return {
    app: {
      nodeEnv: process.env.NODE_ENV ?? 'development',
      port: Number(process.env.PORT ?? 3000),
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
    redis,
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
 * Hỗ trợ TLS (rediss://) và chỉ đính kèm username/password/tls khi cần.
 */
export function buildRedisConnectionOptions(configService: ConfigService): {
  host: string;
  port: number;
  username?: string;
  password?: string;
  tls?: Record<string, never>;
} {
  const redisSection = configService.get<unknown>('redis');
  const fromSection =
    typeof redisSection === 'object' && redisSection !== null
      ? (redisSection as Partial<ParsedRedisConfig>)
      : undefined;

  const host =
    fromSection?.host ?? configService.get<string>('redis.host') ?? 'localhost';
  const port =
    fromSection?.port ?? configService.get<number>('redis.port') ?? 6379;
  const username = fromSection?.username?.trim();
  const password = (
    fromSection !== undefined
      ? fromSection.password
      : configService.get<string>('redis.password')
  )?.trim();
  const useTls = fromSection?.tls === true;

  return {
    host,
    port,
    ...(username ? { username } : {}),
    ...(password ? { password } : {}),
    ...(useTls ? { tls: {} } : {}),
  };
}

export type AppConfig = ReturnType<typeof configuration>;
export default configuration;
