# Spec 02 — Dựng Hạ tầng Docker & Tách Tiến trình API / Worker

## 1. Mục tiêu & Tư duy thiết kế

1. **Chạy sạch toàn bộ hệ thống bằng một lệnh duy nhất**: Đáp ứng yêu cầu của `demo.md` là bật đồng bộ 4 dịch vụ: `postgres` (PostgreSQL 16), `redis` (Redis 7), `api` (HTTP server) và `worker` (tiến trình chạy nền BullMQ) qua `docker compose up`.
2. **Dùng `Dockerfile` multi-stage với `node:22-slim`**: Tách giai đoạn cài phụ thuộc, build mã TypeScript sang JavaScript, và giai đoạn chạy thật để ảnh Docker gọn nhẹ nhưng vẫn đầy đủ thư viện hệ thống (`openssl` cho Prisma, build tool cho `bcrypt`).
3. **Tách rời tiến trình `api` và `worker` từ cùng 1 Image**: Dùng chung mã nguồn và cùng một Docker image, chỉ khác lệnh khởi chạy (`node dist/main` cho `api` và `node dist/worker` cho `worker`). Cách này ngăn việc xuất file CSV 150.000 dòng làm nghẽn luồng Event Loop của API đang phục vụ người dùng.

---

## 2. Cấu trúc File & Luồng đi dữ liệu

### Các file cần tạo

1. `.dockerignore`
2. `Dockerfile`
3. `docker-compose.yml`
4. `src/worker.module.ts` và `src/worker.ts` (khung khởi tạo ban đầu để Worker chạy được khi kiểm tra Docker; phần xử lý job sẽ gắn ở Spec 08).

### Luồng phụ thuộc khởi động trong Docker Compose

```mermaid
flowchart TD
    PG["postgres:16-alpine (healthcheck pg_isready)"] -->|service_healthy| API["api (node dist/main :3000)"]
    PG -->|service_healthy| WK["worker (node dist/worker)"]
    RD["redis:7-alpine (healthcheck redis-cli ping)"] -->|service_healthy| API
    RD -->|service_healthy| WK
    API <-->|"./exports:/app/exports"| WK
```

---

## 3. Khung hàm & Hướng dẫn tự code từng bước

### Bước 3.1. Tạo `.dockerignore`

Liệt kê các thư mục không được copy vào context lúc build Docker để tăng tốc build và tránh ghi đè `node_modules` của máy host:

- `node_modules`
- `dist`
- `.git`
- `.env`
- `exports`
- `docs`

### Bước 3.2. Thiết kế `Dockerfile` (Multi-stage)

Viết 4 tầng (stage) trong `Dockerfile`:

1. **Stage `base`**:
   - Dùng `FROM node:22-slim AS base`.
   - Cài `openssl` (Prisma Query Engine cần `libssl` để chạy trên Debian slim) bằng `apt-get update && apt-get install -y openssl ca-certificates && rm -rf /var/lib/apt/lists/*`.
   - Bật `corepack enable` để có sẵn `pnpm`.
   - Đặt `WORKDIR /app`.
2. **Stage `deps`**:
   - Copy `package.json` và `pnpm-lock.yaml`.
   - Chạy `pnpm install --frozen-lockfile`.
3. **Stage `builder`**:
   - Copy `node_modules` từ `deps` và toàn bộ mã nguồn còn lại.
   - Nếu đã có thư mục `prisma/` thì chạy `pnpm prisma generate` (ở chặng 02 chưa có `schema.prisma`, bạn có thể tạo 1 schema rỗng hoặc thêm bước này ngay sau khi xong Spec 03).
   - Chạy `pnpm run build` để sinh thư mục `dist/`.
4. **Stage `runner`**:
   - Dùng `FROM base AS runner`, đặt `ENV NODE_ENV=production`.
   - Copy `package.json`, `pnpm-lock.yaml`, `node_modules`, `dist/` (và `prisma/` sau khi hoàn thành Spec 03) từ `builder`.
   - Tạo sẵn thư mục `/app/exports`.
   - `EXPOSE 3000` và lệnh mặc định `CMD ["node", "dist/main"]`.

### Bước 3.3. Thiết kế `docker-compose.yml`

Định nghĩa 4 service cùng nằm trong một bridge network mặc định:

1. **`postgres`**:
   - Image: `postgres:16-alpine`.
   - Biến môi trường: `POSTGRES_USER=taskflow`, `POSTGRES_PASSWORD=taskflow123`, `POSTGRES_DB=taskflow_db`.
   - Cổng: `5432:5432`.
   - Volume: `pg_data:/var/lib/postgresql/data` (giữ dữ liệu khi tắt container).
   - Healthcheck: `test: ["CMD-SHELL", "pg_isready -U taskflow -d taskflow_db"]`, `interval: 5s`, `timeout: 5s`, `retries: 5`.
2. **`redis`**:
   - Image: `redis:7-alpine`.
   - Cổng: `6379:6379`.
   - Command: `redis-server --appendonly yes`.
   - Volume: `redis_data:/data`.
   - Healthcheck: `test: ["CMD", "redis-cli", "ping"]`, `interval: 5s`, `timeout: 5s`, `retries: 5`.
3. **`api`**:
   - Build từ `.` (`context: .`, `dockerfile: Dockerfile`).
   - Command: `node dist/main` (ở Spec 03 xong có thể đổi thành chạy `npx prisma migrate deploy && node dist/main` khi khởi động).
   - Cổng: `3000:3000`.
   - Biến môi trường: trỏ `DATABASE_URL` tới host `postgres` (`@postgres:5432`) và `REDIS_HOST=redis` (lưu ý: trong mạng Docker, tên service chính là tên host, không dùng `localhost`).
   - Volume: `./exports:/app/exports`.
   - `depends_on`: chờ cả `postgres` và `redis` đạt `condition: service_healthy`.
   - Healthcheck: kiểm tra `GET http://localhost:3000/api/v1/health` (bắt đầu từ Spec 04; tạm thời có thể kiểm tra cổng TCP hoặc `/` ở chặng 02).
4. **`worker`**:
   - Build giống `api` (dùng chung image).
   - Command: `node dist/worker`.
   - Biến môi trường: giống `api` (`DATABASE_URL` trỏ `@postgres:5432`, `REDIS_HOST=redis`).
   - Volume: `./exports:/app/exports` (dùng chung thư mục với `api` để file xuất ra xem được ngay từ máy host hoặc qua API).
   - `depends_on`: chờ cả `postgres` và `redis` đạt `condition: service_healthy`.

### Bước 3.4. Tạo khung `src/worker.module.ts` và `src/worker.ts`

1. Trong `src/worker.module.ts`, khai báo `@Module({ imports: [ConfigModule.forRoot({ isGlobal: true, validate: validateEnv, load: [configuration] })] })` cho `export class WorkerModule {}` (các module DB, Redis, BullMQ sẽ gắn thêm ở Spec 04 và Spec 08).
2. Trong `src/worker.ts`, viết hàm `bootstrapWorker()`:

```ts
async function bootstrapWorker(): Promise<void> {
  // Bước 1: Gọi NestFactory.createApplicationContext(WorkerModule) (không mở cổng HTTP).
  // Bước 2: Bật app.enableShutdownHooks() để Worker hoàn tất nốt job đang chạy trước khi container tắt.
  // Bước 3: Ghi log xác nhận Worker đã khởi động thành công.
}
```

---

## 4. Bẫy kỹ thuật & Điểm nhấn khi thuyết trình Seminar

1. **Bẫy `node:alpine` với Prisma và `bcrypt`**: Dùng Alpine dễ bị thiếu thư viện chuẩn `glibc` và `openssl` khiến Prisma Query Engine hoặc module C++ của `bcrypt` lỗi lúc chạy thật. Chọn `node:22-slim` (nền Debian) đánh đổi thêm vài chục MB nhưng cài đặt ổn định tuyệt đối.
2. **Bẫy `depends_on` không có `healthcheck`**: Nếu chỉ viết `depends_on: [postgres]`, Docker chỉ đợi container Postgres _bắt đầu khởi chạy_ chứ chưa sẵn sàng nhận kết nối. API và Worker sẽ chết ngay giây đầu tiên và lặp lại vòng lặp khởi động (crash loop). Bắt buộc phải có `condition: service_healthy`.
3. **Bẫy dùng `localhost` bên trong container**: Trong mạng nội bộ Docker Compose, `localhost` của container `api` chính là bản thân container `api`, không phải máy host hay container `postgres`. Kết nối DB từ container `api` phải dùng host là `postgres`, Redis phải dùng host là `redis`.
4. **Điểm nhấn Seminar**: Trình bày lý do dùng `createApplicationContext` cho `worker.ts` — đây là mô hình chuẩn giúp mở rộng độc lập số lượng Worker (scale ngang) khi hàng đợi xuất file tăng đột biến mà không tốn tài nguyên nhân bản phần HTTP Server.

---

## 5. Bài kiểm tra nghiệm thu chặng (Verification)

1. Kiểm tra file cấu hình không lỗi cú pháp:
   ```bash
   docker compose config --quiet && echo "Compose OK"
   ```
2. Build và khởi chạy toàn cụm 4 container:
   ```bash
   docker compose up -d --build
   docker compose ps
   ```
   Kết quả mong đợi: `postgres` và `redis` ở trạng thái `healthy`; `api` và `worker` ở trạng thái `Up` (không bị `Restarting`).
3. Xem log của cả `api` và `worker`:
   ```bash
   docker compose logs --tail=30 api worker
   ```
   Kết quả mong đợi: Không có lỗi thiếu biến môi trường hoặc lỗi biên dịch native.
4. Dừng cụm container khi cần làm việc tiếp trên host (hoặc giữ `postgres` và `redis` chạy để code tiếp Spec 03):
   ```bash
   docker compose stop api worker
   ```
