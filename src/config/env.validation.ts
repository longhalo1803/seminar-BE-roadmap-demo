import { z } from 'zod';

/**
 * Kiểm tra toàn bộ biến môi trường (.env) ngay lúc khởi động ứng dụng bằng Zod.
 * Hỗ trợ cả cấu hình tách rời (Docker / local dev) lẫn chuỗi gộp từ Vercel Marketplace
 * (DATABASE_URL / DATABASE_URL_POOLED cho Prisma Postgres và REDIS_URL / KV_URL cho Upstash Redis).
 */
const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'production', 'test']),
    PORT: z.coerce.number().int().min(1).max(65535),
    APP_CORS_ORIGIN: z.string().trim().min(1).optional(),

    // Thông số kết nối PostgreSQL tách rời + chuỗi DATABASE_URL / DATABASE_URL_POOLED
    DATABASE_HOST: z.string().trim().min(1).optional(),
    DATABASE_PORT: z.coerce.number().int().min(1).max(65535).optional(),
    DATABASE_USERNAME: z.string().trim().min(1).optional(),
    DATABASE_PASSWORD: z.string().min(1).optional(),
    DATABASE_NAME: z.string().trim().min(1).optional(),
    DATABASE_URL: z.string().trim().min(1).optional(),
    DATABASE_URL_POOLED: z.string().trim().min(1).optional(),
    DB_LOG_QUERIES: z.enum(['true', 'false']),

    // Kết nối Redis (hỗ trợ cả REDIS_HOST/REDIS_PORT lẫn REDIS_URL/KV_URL có TLS)
    REDIS_HOST: z.string().trim().min(1).optional(),
    REDIS_PORT: z.coerce.number().int().min(1).max(65535).optional(),
    REDIS_PASSWORD: z
      .string()
      .trim()
      .transform((v) => (v.length > 0 ? v : undefined))
      .optional(),
    REDIS_URL: z.string().trim().min(1).optional(),
    KV_URL: z.string().trim().min(1).optional(),
    REDIS_TLS: z.enum(['true', 'false']).optional(),

    // Khóa ký JWT bắt buộc tối thiểu 32 ký tự để đảm bảo an toàn cho thuật toán HS256
    JWT_ACCESS_SECRET: z
      .string()
      .min(32, 'JWT_ACCESS_SECRET phải dài tối thiểu 32 ký tự'),
    JWT_ACCESS_EXPIRES_IN: z.string().trim().min(1),
    JWT_REFRESH_SECRET: z
      .string()
      .min(32, 'JWT_REFRESH_SECRET phải dài tối thiểu 32 ký tự'),
    JWT_REFRESH_EXPIRES_IN: z.string().trim().min(1),

    // Thư mục lưu file CSV xuất từ Worker & cờ chạy Worker nhúng trong tiến trình API (Demo Vercel)
    EXPORT_DIR: z.string().trim().min(1),
    ENABLE_EMBEDDED_WORKER: z.enum(['true', 'false']).optional(),
  })
  .superRefine((data, ctx) => {
    const hasDatabaseUrl = Boolean(
      data.DATABASE_URL || data.DATABASE_URL_POOLED,
    );
    const hasSplitDatabase = Boolean(
      data.DATABASE_HOST &&
      data.DATABASE_PORT &&
      data.DATABASE_USERNAME &&
      data.DATABASE_PASSWORD &&
      data.DATABASE_NAME,
    );

    if (!hasDatabaseUrl && !hasSplitDatabase) {
      ctx.addIssue({
        code: 'custom',
        path: ['DATABASE_URL'],
        message:
          'Cần khai báo DATABASE_URL (hoặc DATABASE_URL_POOLED) hoặc đầy đủ bộ biến DATABASE_HOST/PORT/USERNAME/PASSWORD/NAME',
      });
    }

    const redisUrl = data.REDIS_URL ?? data.KV_URL;
    if (redisUrl) {
      try {
        const parsed = new URL(redisUrl);
        if (parsed.protocol !== 'redis:' && parsed.protocol !== 'rediss:') {
          ctx.addIssue({
            code: 'custom',
            path: [data.REDIS_URL ? 'REDIS_URL' : 'KV_URL'],
            message: 'Redis URL phải dùng giao thức redis:// hoặc rediss://',
          });
        }
      } catch {
        ctx.addIssue({
          code: 'custom',
          path: [data.REDIS_URL ? 'REDIS_URL' : 'KV_URL'],
          message: 'Redis URL không đúng định dạng URI',
        });
      }
    } else if (!data.REDIS_HOST || !data.REDIS_PORT) {
      ctx.addIssue({
        code: 'custom',
        path: ['REDIS_HOST'],
        message:
          'Cần khai báo REDIS_URL / KV_URL hoặc đầy đủ REDIS_HOST và REDIS_PORT',
      });
    }
  });

export type EnvironmentVariables = z.infer<typeof envSchema>;

export function validateEnv(
  config: Record<string, unknown>,
): EnvironmentVariables {
  const result = envSchema.safeParse(config);

  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `- ${issue.path.join('.')}: ${issue.message}`)
      .join('\n');

    throw new Error(`Kiểm tra biến môi trường thất bại:\n${details}`);
  }

  return result.data;
}
