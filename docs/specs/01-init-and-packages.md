# Spec 01 — Khởi tạo dự án, cài đặt Package bằng `pnpm` và Kiểm tra Biến môi trường

## 1. Mục tiêu & Tư duy thiết kế

1. **Khởi tạo bộ khung chuẩn sản phẩm**: Dùng NestJS CLI kết hợp `pnpm` ở chế độ `strict` của TypeScript ngay từ đầu để bắt sớm lỗi kiểu dữ liệu (`null`, `undefined`, ép kiểu sai).
2. **Quản lý thư viện gọn, đúng phiên bản**: Khóa Prisma ở phiên bản `^6` (`prisma@^6`, `@prisma/client@^6`) để tương thích mượt với cấu trúc CommonJS mặc định của NestJS, tránh lỗi cấu hình ESM phức tạp khi dựng hệ thống.
3. **Fail-fast với biến môi trường (Environment Validation)**: Thay vì để app chạy lên rồi mới văng lỗi khó hiểu khi thiếu `JWT_SECRET` hoặc sai định dạng cổng `PORT`, ta ép ứng dụng kiểm tra toàn bộ `.env` ngay lúc khởi động. Thiếu hoặc sai một biến là dừng ngay lập tức và in ra tên biến lỗi.

---

## 2. Cấu trúc File & Luồng đi dữ liệu

### Lệnh khởi tạo và cài đặt thư viện

Chạy tại thư mục gốc `seminar-BE-task-manager`:

```bash
# 1. Khởi tạo khung NestJS bằng pnpm (chọn giữ lại demo.md và docs/ đang có)
pnpm dlx @nestjs/cli new . --package-manager pnpm --strict --skip-git

# 2. Nhóm Production dependencies
pnpm add @nestjs/config @nestjs/swagger swagger-ui-express
pnpm add @nestjs/jwt @nestjs/passport passport passport-jwt bcrypt
pnpm add @nestjs/bullmq bullmq ioredis
pnpm add @prisma/client@^6
pnpm add class-validator class-transformer fast-csv

# 3. Nhóm Dev dependencies
pnpm add -D prisma@^6 tsx @types/bcrypt @types/passport-jwt
```

Lưu ý: Nếu `pnpm` hỏi xác nhận build script cho `bcrypt` hoặc `@prisma/engines`, chạy `pnpm approve-builds` rồi chọn chấp nhận để biên dịch module native.

### Cây thư mục mục tiêu toàn dự án

Bạn tạo trước các thư mục rỗng cần dùng để nắm bức tranh tổng thể:

```text
seminar-BE-task-manager/
├── .env
├── .env.example
├── .dockerignore
├── Dockerfile
├── docker-compose.yml
├── package.json
├── tsconfig.json
├── prisma/
│   ├── schema.prisma
│   └── seed.ts
├── exports/                       # Thư mục chứa file CSV do Worker xuất ra
├── docs/specs/                    # Bộ spec hiện tại
└── src/
    ├── main.ts                    # Điểm chạy HTTP API (:3000)
    ├── worker.ts                  # Điểm chạy BullMQ Worker độc lập
    ├── app.module.ts
    ├── worker.module.ts
    ├── config/
    │   ├── env.validation.ts      # Kiểm tra biến môi trường lúc khởi động
    │   └── configuration.ts       # Gom nhóm config có kiểu dữ liệu rõ ràng
    ├── common/
    │   ├── constants/
    │   ├── decorators/
    │   ├── exceptions/
    │   ├── filters/
    │   ├── guards/
    │   └── interceptors/
    ├── database/
    │   ├── prisma.module.ts
    │   └── prisma.service.ts
    ├── redis/
    │   ├── redis.module.ts
    │   └── redis.service.ts
    └── modules/
        ├── auth/
        ├── projects/
        ├── tasks/
        └── jobs/
```

### Luồng kiểm tra cấu hình lúc khởi động

```mermaid
flowchart LR
    ENV[".env / Docker env"] --> CFG["ConfigModule.forRoot(validate)"]
    CFG --> VAL["validateEnv(rawConfig) dùng class-validator"]
    VAL -->|Hợp lệ| APP["Khởi chạy NestJS & đọc Typed Config"]
    VAL -->|Thiếu / sai kiểu| CRASH["Ném Error và dừng tiến trình ngay"]
```

---

## 3. Khung hàm & Hướng dẫn tự code từng bước

### Bước 3.1. Tạo `.env.example` và `.env`

Tạo file `.env.example` làm mẫu chuẩn (không chứa mật khẩu thật trên git), rồi copy sang `.env` để chạy cục bộ:

```dotenv
NODE_ENV=development
PORT=3000

# PostgreSQL
DATABASE_URL="postgresql://taskflow:taskflow123@localhost:5432/taskflow_db?schema=public"
DB_LOG_QUERIES=false

# Redis
REDIS_HOST=localhost
REDIS_PORT=6379

# JWT Secrets (tối thiểu 32 ký tự)
JWT_ACCESS_SECRET=dev_access_secret_key_change_in_prod_32chars
JWT_ACCESS_EXPIRES_IN=15m
JWT_REFRESH_SECRET=dev_refresh_secret_key_change_in_prod_32chars
JWT_REFRESH_EXPIRES_IN=7d

# Export directory
EXPORT_DIR=./exports
```

### Bước 3.2. Viết `src/config/env.validation.ts`

1. Định nghĩa `enum Environment` gồm `Development = 'development'`, `Production = 'production'`, `Test = 'test'`.
2. Định nghĩa class `EnvironmentVariables` với các trường khớp `.env.example` và gắn decorator kiểm tra:
   - `NODE_ENV`: `@IsEnum(Environment)`, `@IsOptional()` (mặc định `development`).
   - `PORT`: `@Type(() => Number)`, `@IsInt()`, `@Min(1)`, `@Max(65535)`.
   - `DATABASE_URL`: `@IsString()`, `@IsNotEmpty()`.
   - `DB_LOG_QUERIES`: `@IsOptional()`, `@IsString()` (sẽ ép sang boolean ở bước đọc config).
   - `REDIS_HOST`: `@IsString()`, `@IsNotEmpty()`.
   - `REDIS_PORT`: `@Type(() => Number)`, `@IsInt()`, `@Min(1)`, `@Max(65535)`.
   - `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`: `@IsString()`, `@MinLength(32)`.
   - `JWT_ACCESS_EXPIRES_IN`, `JWT_REFRESH_EXPIRES_IN`: `@IsString()`, `@IsNotEmpty()`.
   - `EXPORT_DIR`: `@IsString()`, `@IsNotEmpty()`.
3. Viết hàm kiểm tra để truyền vào `ConfigModule`:

```ts
export function validateEnv(
  config: Record<string, unknown>,
): EnvironmentVariables {
  // Bước 1: Dùng plainToInstance(EnvironmentVariables, config, { enableImplicitConversion: true })
  //         để chuyển object chuỗi từ process.env sang instance của class.
  // Bước 2: Dùng validateSync(validatedConfig, { skipMissingProperties: false }).
  // Bước 3: Nếu mảng errors.length > 0, gom thông báo lỗi và ném Error rõ ràng tên từng biến sai.
  // Bước 4: Trả về validatedConfig.
}
```

### Bước 3.3. Viết `src/config/configuration.ts`

Tạo hàm factory trả về object cấu hình đã gom nhóm (`app`, `database`, `redis`, `jwt`, `export`) để các Service sau này gọi qua `ConfigService` không phải ép kiểu thủ công nhiều lần:

```ts
export default () => ({
  // Đọc process.env và nhóm thành:
  // app: { nodeEnv, port, exportDir }
  // database: { url, logQueries: process.env.DB_LOG_QUERIES === 'true' }
  // redis: { host, port: Number(process.env.REDIS_PORT || 6379) }
  // jwt: { accessSecret, accessExpiresIn, refreshSecret, refreshExpiresIn }
});
```

### Bước 3.4. Đăng ký `ConfigModule` trong `src/app.module.ts` và cập nhật `package.json`

1. Trong `src/app.module.ts`, import `ConfigModule.forRoot({ isGlobal: true, validate: validateEnv, load: [configuration] })` ở vị trí đầu tiên của mảng `imports`.
2. Bổ sung vào `scripts` của `package.json`:
   - `"start:worker:dev": "nest start --watch --entryFile worker"`
   - `"start:worker:prod": "node dist/worker"`
   - `"prisma:generate": "prisma generate"`
   - `"prisma:migrate": "prisma migrate dev"`
   - `"prisma:seed": "tsx prisma/seed.ts"`
3. Bổ sung vào `package.json` khối `"prisma": { "seed": "tsx prisma/seed.ts" }`.

---

## 4. Bẫy kỹ thuật & Điểm nhấn khi thuyết trình Seminar

1. **Bẫy thư viện ma (Phantom Dependencies) với `pnpm`**: Khác với `npm` trải phẳng mọi gói con ra `node_modules`, `pnpm` tạo liên kết chặt chẽ. Bạn import gói nào trong code thì bắt buộc phải khai báo gói đó trong `package.json`, giúp bản build Docker không bị lỗi thiếu module bất ngờ.
2. **Bẫy ép kiểu số từ `process.env`**: Mọi giá trị trong `process.env` đều là `string` (`"6379"`, `"false"`). Nếu dùng `Boolean("false")` trong JavaScript, kết quả sẽ là `true`! Luôn so sánh chuỗi tường minh `=== 'true'` hoặc dùng `class-transformer` cho các trường số.
3. **Bẫy `JWT_SECRET` ngắn hoặc rỗng**: Nếu quên khai báo biến môi trường trong lúc dựng Docker, hệ thống không fail-fast sẽ chạy âm thầm rồi trả lỗi `500` ở mọi API đăng nhập. Kiểm tra ngay lúc boot là tiêu chuẩn của hệ thống production.

---

## 5. Bài kiểm tra nghiệm thu chặng (Verification)

1. Kiểm tra cài đặt sạch và build TypeScript không lỗi:
   ```bash
   pnpm run build
   ```
2. Thử nghiệm cơ chế fail-fast: tạm thời xóa dòng `JWT_ACCESS_SECRET` trong `.env` (hoặc sửa ngắn dưới 32 ký tự) rồi chạy:
   ```bash
   pnpm run start:dev
   ```
   Kết quả mong đợi: Tiến trình lập tức dừng và in lỗi chỉ rõ `JWT_ACCESS_SECRET` không hợp lệ. Khôi phục lại `.env`, chạy lại `pnpm run start:dev` thấy app khởi động thành công trên cổng `3000`.
3. Kiểm tra trang mặc định `curl -i http://localhost:3000` trả về `200 OK` (`Hello World!`).
