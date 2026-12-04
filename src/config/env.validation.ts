import { z } from 'zod';

/**
 * Kiểm tra toàn bộ biến môi trường (.env) ngay lúc khởi động ứng dụng bằng Zod.
 * Hỗ trợ cả cấu hình tách rời (DATABASE_HOST/PORT/USERNAME/PASSWORD/NAME)
 * lẫn chuỗi gộp DATABASE_URL (dùng cho Prisma CLI).
 */
const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'production', 'test']),
    APP_PORT: z.coerce.number().int().min(1).max(65535),
    APP_CORS_ORIGIN: z.string().trim().min(1).optional(),

    // Thông số kết nối PostgreSQL tách rời + chuỗi DATABASE_URL cho Prisma CLI
    DATABASE_HOST: z.string().trim().min(1),
    DATABASE_PORT: z.coerce.number().int().min(1).max(65535),
    DATABASE_USERNAME: z.string().trim().min(1),
    DATABASE_PASSWORD: z.string().min(1).optional(),
    DATABASE_NAME: z.string().trim().min(1),
    DATABASE_URL: z.string().trim().min(1).optional(),
    DB_LOG_QUERIES: z.enum(['true', 'false']),

    // Kết nối Redis (dùng chung cho Cache và hàng đợi BullMQ)
    REDIS_HOST: z.string().trim().min(1, 'REDIS_HOST không được để trống'),
    REDIS_PORT: z.coerce.number().int().min(1).max(65535),
    REDIS_PASSWORD: z
      .string()
      .trim()
      .transform((v) => (v.length > 0 ? v : undefined))
      .optional(),

    // Khóa ký JWT bắt buộc tối thiểu 32 ký tự để đảm bảo an toàn cho thuật toán HS256
    JWT_ACCESS_SECRET: z
      .string()
      .min(32, 'JWT_ACCESS_SECRET phải dài tối thiểu 32 ký tự'),
    JWT_ACCESS_EXPIRES_IN: z.string().trim().min(1),
    JWT_REFRESH_SECRET: z
      .string()
      .min(32, 'JWT_REFRESH_SECRET phải dài tối thiểu 32 ký tự'),
    JWT_REFRESH_EXPIRES_IN: z.string().trim().min(1),

    // Thư mục lưu file CSV xuất từ Worker
    EXPORT_DIR: z.string().trim().min(1),
  })
  .superRefine((data, ctx) => {
    if (!data.DATABASE_URL && !data.DATABASE_PASSWORD) {
      ctx.addIssue({
        code: 'custom',
        path: ['DATABASE_URL'],
        message: 'Cần khai báo DATABASE_URL hoặc bộ biến DATABASE_PASSWORD',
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
