# TaskFlow API — Seminar Backend Roadmap Demo

Hệ thống Backend API Quản lý Công việc (**NestJS + PostgreSQL + Prisma 6 + Redis + BullMQ + Zod + Docker + Caddy**) xây dựng gọn gàng, có comment tiếng Việt giải thích từng bước trong mã nguồn, kèm số liệu đo thực tế trên **500.000 `tasks`** và **1.000.000 `task_logs`** để trình bày Slide và chạy Live Demo Seminar.

---

## 1. Kiến trúc hệ thống (Slide tổng quan)

Một mã nguồn duy nhất nhưng tách thành **2 tiến trình chạy độc lập** trong Docker Compose (`api` nhận HTTP request ở cổng `3000`, `worker` chạy ngầm xử lý xuất file CSV) để tác vụ nặng không làm treo API chính. Ở môi trường production (`docker-compose.prod.yml`), **Caddy 2** đứng trước cấp HTTPS tự động và reverse proxy về `api:3000`; `postgres` và `redis` chỉ giao tiếp trong mạng nội bộ Docker.

```mermaid
flowchart LR
    C["Client / Browser / Swagger"] --> CD["Dev: 127.0.0.1:3000 | Prod: Caddy :80/:443"]
    CD --> API["API Container (src/main.ts :3000)"]
    API --> PG[("PostgreSQL 16 (5 bảng, 1.5M dòng)")]
    API --> RD[("Redis 7 (Auth + Cache + BullMQ)")]
    RD --> WK["Worker Container (src/worker.ts)"]
    WK --> PG
    WK --> FS["Shared Folder (./exports/*.csv, UID 1000)"]
```

### Luồng đi của 1 Request trong NestJS

```text
HTTP Request
  -> 1. JwtAuthGuard (kiểm tra Bearer Token, bỏ qua nếu có @Public)
  -> 2. RolesGuard (kiểm tra vai trò ADMIN / MANAGER / MEMBER -> 403 nếu vượt quyền)
  -> 3. ResponseTransformInterceptor (đo X-Response-Time và đếm X-Query-Count)
  -> 4. ZodValidationPipe (kiểm tra dữ liệu đầu vào bằng Zod + nestjs-zod -> 400 nếu sai/thừa trường)
  -> 5. Controller -> Service -> PostgreSQL / Redis / BullMQ
  -> 6. Trả khung JSON chuẩn: { success: true, data, meta? } hoặc AllExceptionsFilter { success: false, errorCode, ... }
```

---

## 2. Khởi chạy nhanh bằng Docker & Giao diện Web

### Bước 1: Tạo file `.env` và bật toàn bộ container (`postgres`, `redis`, `api`, `worker`)

```bash
cp .env.example .env
# (Tùy chọn) Chỉnh sửa DATABASE_PASSWORD, REDIS_PASSWORD, APP_DOMAIN và khóa JWT trong .env
make up
docker compose ps
```

_(Hoặc chạy trực tiếp `docker compose up -d --build`.)_

**Biến môi trường đáng chú ý trong `.env`:**

- `REDIS_PASSWORD`: bắt buộc khai báo trong `.env` khi chạy Docker Compose (`--requirepass`, thiếu biến Compose sẽ báo lỗi ngay; trên production cần dùng chuỗi ngẫu nhiên mạnh).
- `APP_DOMAIN`: tên miền dùng cho `deploy/Caddyfile` ở chế độ production (mặc định `localhost`).
- `postgres` (`127.0.0.1:${DATABASE_PORT:-5432}`), `redis` (`127.0.0.1:${REDIS_PORT:-6379}`), và `api` (`127.0.0.1:${APP_PORT:-3000}`) chỉ lắng nghe trên loopback `127.0.0.1` — vừa kết nối được từ `localhost` khi dev (`start:dev`, `test:e2e`, DB GUI), vừa không lộ cổng ra Internet trên VPS. Thư mục `./exports` trên host được mount vào `/app/exports` (container chạy dưới user `node` UID `1000`).

### Bước 2: Nạp 1,5 triệu dòng dữ liệu mẫu (500.000 `tasks` + 1.000.000 `task_logs`)

Vì PostgreSQL chỉ chạy trong mạng nội bộ Docker, hãy chạy seed bên trong container `api` bằng lệnh:

```bash
make seed
```

### Bước 3: Mở giao diện Web, Slide thuyết trình & Swagger UI

| Trang / Endpoint              | Đường dẫn local                              | Mô tả                                                               |
| :---------------------------- | :------------------------------------------- | :------------------------------------------------------------------ |
| **Trang điều hướng**          | `http://localhost:3000/`                     | Lối vào trung tâm cho toàn bộ Slide, Live Demo và Swagger           |
| **Slide chính (21 trang)**    | `http://localhost:3000/slides.html`          | Slide lý thuyết Database & API Architecture                         |
| **Slide Nâng cao (13 trang)** | `http://localhost:3000/slides-advanced.html` | Slide chuyên sâu Isolation, Locking, Outbox, Caching, Observability |
| **Live Demo Split-Screen**    | `http://localhost:3000/demo.html`            | Giao diện mô phỏng 6 bước Request Lifecycle & lỗi BE trực quan      |
| **Swagger UI (OpenAPI)**      | `http://localhost:3000/docs`                 | Tài liệu API tương tác để gửi request trực tiếp                     |
| **Healthcheck**               | `http://localhost:3000/api/v1/health`        | Kiểm tra kết nối PostgreSQL & Redis                                 |

### Các lệnh `Makefile` hỗ trợ thuyết trình

| Lệnh                | Tác dụng                                                                                                                                                      |
| :------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `make up`           | Build image local và khởi động 4 container dev (`docker compose up -d --build`)                                                                               |
| `make seed`         | Chạy `npx tsx prisma/seed.ts` trong container `api` để nạp 1,5 triệu dòng dữ liệu                                                                             |
| `make demo-reset`   | Chạy `scripts/demo-reset.sh`: khôi phục đầy đủ Index bảng `tasks`, đưa Task #1 về `TODO`, đồng bộ `task_count`, xóa user test `hocvien_*` và `FLUSHALL` Redis |
| `make demo-explain` | Chạy `scripts/explain-demo.sql` trực tiếp trên PostgreSQL để in `EXPLAIN (ANALYZE, BUFFERS)` Before / Trap / After                                            |

### Tài khoản Demo sẵn có sau khi Seed (cùng mật khẩu `TaskFlow@123`)

| Vai trò   | Email                    | Quyền hạn trong hệ thống                                                 |
| :-------- | :----------------------- | :----------------------------------------------------------------------- |
| `ADMIN`   | `admin@taskflow.local`   | Toàn quyền: tạo dự án, tạo/xóa/xem tất cả công việc, xuất CSV, chạy demo |
| `MANAGER` | `manager@taskflow.local` | Tạo dự án, tạo/xóa/xem công việc, xuất CSV, chạy demo                    |
| `MEMBER`  | `member@taskflow.local`  | Chỉ xem và cập nhật trạng thái công việc giao cho **chính mình**         |

---

## 3. Các hạng mục kỹ thuật đã xây dựng (Nội dung đưa vào Slide)

### 3.1. Xác thực & Phân quyền (`src/modules/auth/`, `src/common/guards/`)

- **Đăng ký (`POST /api/v1/auth/register`) & Đăng nhập (`POST /api/v1/auth/login`)**:
  - Kiểm tra dữ liệu bằng **Zod + `nestjs-zod`** với `z.strictObject()` -> tự động từ chối mọi trường dư thừa (`"role": "ADMIN"`) với mã `400 VALIDATION_ERROR`.
  - Chống dò email (Timing Attack): luôn chạy `bcrypt.compare` với chuỗi hash giả kể cả khi email không tồn tại.
  - Tài khoản tự đăng ký luôn cố định vai trò `MEMBER`.
- **Refresh Token Rotation & Reuse Detection (`POST /api/v1/auth/refresh`)**:
  - Lưu bản băm **SHA-256** của Refresh Token vào bảng `refresh_tokens` (không dùng `bcrypt` vì `bcrypt` cắt chuỗi > 72 byte và không tra cứu trực tiếp qua Unique Index được).
  - Mỗi lần làm mới sẽ thu hồi token cũ và sinh token mới cùng `familyId` trong 1 Transaction.
  - Nếu một token **đã thu hồi** vẫn bị gửi lên (dấu hiệu bị đánh cắp), hệ thống lập tức thu hồi **toàn bộ phiên đăng nhập** của tài khoản đó và trả `401 AUTH_TOKEN_REUSE_DETECTED`.
- **Phân quyền 2 lớp (RBAC + Ownership)**:
  - Lớp 1 (`RolesGuard`): Chặn `MEMBER` gọi API của `ADMIN`/`MANAGER` (`403 AUTH_FORBIDDEN`), bao gồm cả các endpoint benchmark/demo nhạy cảm (`GET /api/v1/tasks/demo-explain`, `POST /api/v1/projects/:id/demo-increment`, `POST /api/v1/projects/:id/demo-pool-hold`).
  - Lớp 2 (Ownership trong `TasksService`): Chặn `MEMBER` xem hoặc đổi trạng thái công việc của người khác (`403 AUTH_FORBIDDEN`).

### 3.2. Validate & Chuẩn hóa Response/Error (`src/common/filters/`, `src/common/interceptors/`)

- Toàn bộ DTO dùng `createZodDto` từ `nestjs-zod`, tự động đồng bộ sang Swagger qua `cleanupOpenApiDoc`.
- Thành công luôn trả `{ success: true, data, meta? }` kèm bộ header **`X-Response-Time`** (thời gian xử lý tính bằng `ms`) và **`X-Query-Count`** (tổng số câu SQL thực thi trong request đó thông qua `AsyncLocalStorage`).
- Lỗi gom về `AllExceptionsFilter` trả `{ success: false, statusCode, errorCode, message, details?, timestamp, path }`. Lỗi Prisma (`P2002`, `P2025`, `P2003`) được dịch gọn gàng; lỗi `500` chỉ ghi log nội bộ và **không lộ SQL/stack trace**.

### 3.3. Cơ sở dữ liệu & Hiệu năng (`prisma/schema.prisma`, `src/modules/projects/`, `src/modules/tasks/`)

- **5 bảng + 8 Index**: `users`, `refresh_tokens`, `projects`, `tasks`, `task_logs`. Khóa chính `Int` tự tăng giúp tránh phân mảnh B-Tree khi nạp 1,5 triệu dòng.
- **Triệt tiêu lỗi N+1 (`GET /api/v1/projects`)**: Gom toàn bộ danh sách dự án + người quản lý + tổng số task về **2 câu SQL** (`findMany` + `groupBy`), có sẵn cờ `?demoNPlus1=true` chạy `41` câu SQL (hiển thị trực tiếp qua header `X-Query-Count`).
- **Phân trang sâu trên 500.000 dòng (`GET /api/v1/tasks`)**: Dùng **Keyset/Cursor Pagination** mã hóa `(createdAt, id)` bằng Base64URL + kỹ thuật `take: limit + 1` (bỏ hẳn câu `COUNT(*)` chậm chạp), có sẵn `?mode=offset&page=2000` để so sánh.
- **Transaction nguyên tử (`PATCH /api/v1/tasks/:id/status`)**: Bọc đổi trạng thái task và ghi `task_logs` trong cùng `prisma.$transaction(async (tx) => ...)`, có cờ `simulateError: true` để trình diễn Rollback sạch dữ liệu khi lỗi giữa chừng.
- **Demo lỗi Backend thực chiến (`ADMIN`, `MANAGER`)**:
  - `GET /api/v1/tasks/demo-explain`: Chạy `EXPLAIN (ANALYZE, BUFFERS)` so sánh `DATE(created_at)` làm mù Index (`func_wrap`) vs lọc khoảng `>=` / `<` (`range_opt`).
  - `POST /api/v1/projects/:id/demo-increment`: Trình diễn bẫy Lost Update dưới `READ COMMITTED` (`unsafe` vs `atomic` vs `for_update`).
  - `POST /api/v1/projects/:id/demo-pool-hold`: Trình diễn giữ Transaction lâu gọi tác vụ ngoài làm cạn Connection Pool (`inside_tx` vs `outside_tx`).

### 3.4. Redis Cache-Aside & BullMQ Background Job (`src/redis/`, `src/modules/jobs/`, `src/worker.ts`)

- **Redis Cache (`GET /api/v1/projects/:id/stats`)**: Lưu kết quả thống kê Dự án #1 (150.000 task) vào key `taskflow:project:stats:<projectId>` (TTL `60s`), gắn header `X-Cache: HIT | MISS`. Tự động xóa cache **sau khi DB commit** ở `POST /tasks`, `PATCH /tasks/:id/status`, `DELETE /tasks/:id`.
- **Xuất CSV bất đồng bộ (`POST /api/v1/tasks/export` + `GET /api/v1/jobs/:id`)**:
  - API trả ngay **`202 Accepted`** kèm `jobId` (có hậu tố ngẫu nhiên 6 ký tự từ `randomUUID()` tránh đụng độ khi tạo nhiều job trong cùng mili-giây).
  - Worker chạy ở container riêng, đọc từng lô `2.000` dòng (`id > lastId`) và ghi luồng (`fast-csv`, có chống CSV Formula Injection) vào file tạm `.tmp-<jobId>.csv` rồi đổi tên nguyên tử sang `tasks-<jobId>.csv` -> chống tràn RAM và đảm bảo **Idempotent** khi tự động retry (`3` lần, exponential backoff `2s`).
  - **Tự động dọn dẹp file CSV sau 1 giờ**: Sau khi hoàn tất xuất file, `TaskExportProcessor` gọi `cleanupExpiredExports()` để xóa các file `tasks-*.csv` và `.tmp-*.csv` có thời gian sửa đổi quá **1 giờ** (giữ nguyên `.gitkeep`), tránh đầy ổ đĩa khi vận hành lâu dài.

---

## 4. Số liệu đo thực tế Before / After (Copy thẳng vào Slide)

Toàn bộ con số dưới đây được đo trực tiếp trên cụm Docker của dự án với **500.000 `tasks`** và **1.000.000 `task_logs`** (xem đầy đủ raw `EXPLAIN` tại [docs/benchmark-explain.md](./docs/benchmark-explain.md)):

| Bài toán tối ưu                                          | Trước khi tối ưu (Before)                                                             | Sau khi tối ưu (After)                                                                               | Cải thiện                                            |
| :------------------------------------------------------- | :------------------------------------------------------------------------------------ | :--------------------------------------------------------------------------------------------------- | :--------------------------------------------------- |
| **Query chậm + `EXPLAIN (ANALYZE, BUFFERS)`**            | `Parallel Seq Scan` + `Sort`, đọc `8.622` trang, bỏ `450.000` dòng -> **`27.716 ms`** | `Index Scan` (`idx_tasks_project_status_created_id`), bỏ hẳn `Sort`, đọc `4` trang -> **`0.046 ms`** | Nhanh hơn **~602 lần**, giảm **2.155 lần** trang đọc |
| **Redis Cache (`GET /projects/1/stats` trên 150k task)** | `X-Cache: MISS` (chạy `GROUP BY` DB) -> **`26.44 ms`**                                | `X-Cache: HIT` (đọc RAM Redis) -> **`0.48 ms`**                                                      | Nhanh hơn **~55 lần**                                |
| **Phân trang sâu (`GET /tasks` trên 500k dòng)**         | Offset `page=2000` -> **`32.13 ms`**                                                  | Keyset Cursor -> **`1.76 ms`**                                                                       | Nhanh hơn **~18 lần**                                |
| **Lỗi N+1 (`GET /projects` 20 dự án)**                   | `?demoNPlus1=true` (`41` câu SQL) -> **`264.64 ms`**                                  | Bản tối ưu (`2` câu SQL) -> **`63.62 ms`**                                                           | Nhanh hơn **~4.1 lần**                               |
| **Background Job (`POST /tasks/export`)**                | Chặn HTTP chờ xuất file                                                               | Trả ngay **`202 Accepted` trong `6.02 ms`**, Worker xuất 6.141 dòng + tự Retry thành công ở lần 2    | Phản hồi tức thì, không timeout                      |

---

## 5. Danh sách đầy đủ API (18 Endpoints)

Tiền tố chung: `/api/v1`

| #   | Method   | Endpoint                              | Quyền              | Mô tả                                                                               |
| :-- | :------- | :------------------------------------ | :----------------- | :---------------------------------------------------------------------------------- |
| 1   | `GET`    | `/api/v1/health`                      | Public             | Kiểm tra sống PostgreSQL & Redis                                                    |
| 2   | `POST`   | `/api/v1/auth/register`               | Public             | Đăng ký tài khoản mới (Zod strict, mặc định `MEMBER`)                               |
| 3   | `POST`   | `/api/v1/auth/login`                  | Public             | Đăng nhập nhận `accessToken` + `refreshToken`                                       |
| 4   | `POST`   | `/api/v1/auth/refresh`                | Public             | Xoay vòng Refresh Token + Reuse Detection                                           |
| 5   | `POST`   | `/api/v1/auth/logout`                 | Đã đăng nhập       | Đăng xuất, thu hồi chuỗi phiên hiện tại                                             |
| 6   | `GET`    | `/api/v1/auth/me`                     | Đã đăng nhập       | Xem thông tin tài khoản hiện tại                                                    |
| 7   | `POST`   | `/api/v1/projects`                    | `ADMIN`, `MANAGER` | Tạo dự án mới                                                                       |
| 8   | `GET`    | `/api/v1/projects`                    | Đã đăng nhập       | Danh sách dự án kèm owner & tổng task (hỗ trợ `?demoNPlus1=true`)                   |
| 9   | `GET`    | `/api/v1/projects/:id/stats`          | Đã đăng nhập       | Thống kê task theo trạng thái (Redis Cache `HIT`/`MISS`)                            |
| 10  | `POST`   | `/api/v1/projects/:id/demo-increment` | `ADMIN`, `MANAGER` | Demo bẫy Lost Update (`unsafe` vs `atomic` vs `for_update`)                         |
| 11  | `POST`   | `/api/v1/projects/:id/demo-pool-hold` | `ADMIN`, `MANAGER` | Demo cạn Connection Pool khi giữ Transaction lâu (`inside_tx` vs `outside_tx`)      |
| 12  | `POST`   | `/api/v1/tasks`                       | `ADMIN`, `MANAGER` | Tạo công việc mới (tự xóa cache thống kê)                                           |
| 13  | `GET`    | `/api/v1/tasks/demo-explain`          | `ADMIN`, `MANAGER` | Chạy `EXPLAIN (ANALYZE, BUFFERS)` so sánh `func_wrap` vs `range_opt`                |
| 14  | `GET`    | `/api/v1/tasks`                       | Đã đăng nhập       | Lọc & phân trang Keyset/Offset (`MEMBER` chỉ xem việc của mình)                     |
| 15  | `PATCH`  | `/api/v1/tasks/:id/status`            | Đã đăng nhập       | Đổi trạng thái + ghi `task_logs` trong Transaction (`MEMBER` chỉ sửa việc của mình) |
| 16  | `DELETE` | `/api/v1/tasks/:id`                   | `ADMIN`, `MANAGER` | Xóa công việc (tự xóa cache thống kê)                                               |
| 17  | `POST`   | `/api/v1/tasks/export`                | `ADMIN`, `MANAGER` | Đẩy job xuất CSV vào BullMQ, trả ngay `202 Accepted`                                |
| 18  | `GET`    | `/api/v1/jobs/:id`                    | Chủ job / `ADMIN`  | Xem trạng thái, tiến độ (%) và tên file kết quả của job                             |

---

## 6. Kịch bản Live Demo Seminar (Problem -> Solution -> Live Demo)

### Chặng 1: Docker & Auth + Zod + RBAC (3 phút)

```bash
# 1. Xác nhận 4 container đang chạy khỏe
docker compose ps
curl -i http://localhost:3000/api/v1/health

# 2. Demo Zod chặn trường lạ "role": "ADMIN" (400 VALIDATION_ERROR)
curl -s -X POST http://localhost:3000/api/v1/auth/register \
  -H "Content-Type: application/json" \
  -d '{"email":"hacker@test.local","password":"Password123","fullName":"Hacker","role":"ADMIN"}' | jq

# 3. Đăng nhập MEMBER và thử tạo dự án -> bị chặn 403 AUTH_FORBIDDEN
MEMBER_TOKEN=$(curl -s -X POST http://localhost:3000/api/v1/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"member@taskflow.local","password":"TaskFlow@123"}' | jq -r '.data.accessToken')

curl -s -X POST http://localhost:3000/api/v1/projects \
  -H "Authorization: Bearer $MEMBER_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"name":"Unauthorized Project"}' | jq
```

### Chặng 2: N+1, Phân trang sâu & Tối ưu Query `EXPLAIN ANALYZE` (5 phút)

```bash
ADMIN_TOKEN=$(curl -s -X POST http://localhost:3000/api/v1/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"admin@taskflow.local","password":"TaskFlow@123"}' | jq -r '.data.accessToken')

# So sánh N+1 (41 query) vs Tối ưu (2 query) qua header X-Response-Time và X-Query-Count
curl -s -D - -o /dev/null -H "Authorization: Bearer $ADMIN_TOKEN" "http://localhost:3000/api/v1/projects?demoNPlus1=true" | grep -iE "x-response-time|x-query-count"
curl -s -D - -o /dev/null -H "Authorization: Bearer $ADMIN_TOKEN" "http://localhost:3000/api/v1/projects" | grep -iE "x-response-time|x-query-count"

# So sánh Offset trang sâu vs Keyset Cursor trên 500.000 dòng
curl -s -D - -o /dev/null -H "Authorization: Bearer $ADMIN_TOKEN" "http://localhost:3000/api/v1/tasks?projectId=1&status=IN_PROGRESS&mode=offset&page=2000&limit=20" | grep -iE "x-response-time|x-query-count"
curl -s -D - -o /dev/null -H "Authorization: Bearer $ADMIN_TOKEN" "http://localhost:3000/api/v1/tasks?projectId=1&status=IN_PROGRESS&mode=cursor&limit=20" | grep -iE "x-response-time|x-query-count"

# Chạy EXPLAIN (ANALYZE, BUFFERS) qua API (yêu cầu quyền ADMIN hoặc MANAGER)
curl -s -H "Authorization: Bearer $ADMIN_TOKEN" "http://localhost:3000/api/v1/tasks/demo-explain?mode=func_wrap&date=2026-06-15" | jq
curl -s -H "Authorization: Bearer $ADMIN_TOKEN" "http://localhost:3000/api/v1/tasks/demo-explain?mode=range_opt&date=2026-06-15" | jq
```

Hoặc chạy `make demo-explain` để xem trực tiếp kết quả `EXPLAIN (ANALYZE, BUFFERS)` Before / Trap / After (tài liệu phân tích chi tiết nằm tại [docs/benchmark-explain.md](./docs/benchmark-explain.md)).

### Chặng 3: Redis Cache + Transaction Rollback + BullMQ Async Export (4 phút)

```bash
# 1. Nạp REDIS_PASSWORD từ .env, xóa cache rồi gọi 2 lần để thấy MISS -> HIT
set -a; [ -f .env ] && . ./.env; set +a
docker compose exec -T -e REDISCLI_AUTH="${REDIS_PASSWORD:?REDIS_PASSWORD is required}" redis redis-cli DEL taskflow:project:stats:1
curl -s -D - -o /dev/null -H "Authorization: Bearer $ADMIN_TOKEN" http://localhost:3000/api/v1/projects/1/stats | grep -iE "x-cache|x-response-time|x-query-count"
curl -s -D - -o /dev/null -H "Authorization: Bearer $ADMIN_TOKEN" http://localhost:3000/api/v1/projects/1/stats | grep -iE "x-cache|x-response-time|x-query-count"

# 2. Đổi trạng thái task #1 với simulateError=true (Rollback sạch) rồi đổi thật -> cache tự động MISS
curl -s -X PATCH http://localhost:3000/api/v1/tasks/1/status \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{"status":"DONE","simulateError":true}' | jq

# 3. Xuất CSV bất đồng bộ (trả 202 ngay trong ~6ms, Worker tự retry khi lỗi lần 1, xuất file vào ./exports/ và tự dọn file cũ > 1 giờ)
curl -s -i -X POST http://localhost:3000/api/v1/tasks/export \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{"projectId":2,"status":"DONE","simulateTransientError":true}'

# 4. Đưa toàn bộ DB/Redis/Index về trạng thái sạch sau buổi demo
make demo-reset
```

---

## 7. Bước chuẩn bị repo sạch lịch sử lên GitHub cá nhân (ẩn email công ty)

Nếu repository hiện tại từng có lịch sử commit chứa email nội bộ/công ty, hãy tạo một nhánh lịch sử mới hoàn toàn (`orphan branch`) trước khi đẩy lên GitHub cá nhân để không lộ thông tin cá nhân trong `git log`:

1. **Kiểm tra nội dung slide giới thiệu**: Mở `public/slides.html` (khoảng dòng `1149`, khối `NGƯỜI THỰC HIỆN`) để cập nhật hoặc ẩn tên tác giả theo ý muốn trước khi commit công khai.
2. **Lấy email ẩn danh của GitHub**: Vào `GitHub -> Settings -> Emails`, bật _Keep my email addresses private_ để lấy địa chỉ dạng `<id>+<github-username>@users.noreply.github.com`.
3. **Tạo lịch sử sạch 1 commit duy nhất và đẩy lên repo cá nhân**:

```bash
# 1. Tạo nhánh mới không mang lịch sử commit cũ
git checkout --orphan clean-main

# 2. Cấu hình danh tính Git bằng email noreply của GitHub (chỉ áp dụng cho repo này)
git config user.name "<ten-hien-thi-github>"
git config user.email "<id>+<github-username>@users.noreply.github.com"

# 3. Kiểm tra kỹ không để sót .env hay file tạm trước khi stage
git status
git add -A
git commit -m "feat: initial clean release of TaskFlow API"

# 4. Đưa nhánh sạch thành main (dùng -M để hoạt động cả khi nhánh main cũ đã tồn tại hay chưa) và đổi remote origin sang repo cá nhân
git branch -M main
git remote set-url origin https://github.com/<github-username>/<repo-name>.git

# 5. Đẩy lên GitHub cá nhân (kiểm tra đúng URL repo cá nhân trước khi chạy)
git push -u origin main --force
```

---

## 8. Hướng dẫn deploy Domain thật lên VPS + GitHub Actions CI/CD

### 8.1. Chuẩn bị VPS & Domain

1. **Cấu hình VPS đề xuất**: Ubuntu 22.04 / 24.04 LTS, **2–4 GB RAM**, tối thiểu 20 GB SSD (đủ chạy PostgreSQL 16 + Redis 7 + API + Worker + Caddy và bộ seed 1,5 triệu dòng nếu chạy demo đầy đủ).
2. **Trỏ DNS Domain**: Tạo bản ghi **A record** trỏ `<domain-cua-ban>` (ví dụ `taskflow.example.com`) về địa chỉ IP public của VPS, kiểm tra bằng:
   ```bash
   dig +short <domain-cua-ban>
   ```
3. **Mở tường lửa UFW** (chỉ mở SSH, HTTP và HTTPS; tuyệt đối không mở cổng `5432`, `6379` hay `3000`):
   ```bash
   sudo ufw allow OpenSSH
   sudo ufw allow 80/tcp
   sudo ufw allow 443/tcp
   sudo ufw enable
   sudo ufw status
   ```
4. **Cài Docker Engine & Docker Compose plugin** trên VPS (theo tài liệu chính thức Docker cho Ubuntu), sau đó cấp quyền chạy `docker` cho user deploy (ví dụ `deploy`):
   ```bash
   sudo usermod -aG docker <vps-user>
   ```

### 8.2. Tạo thư mục ứng dụng & file `.env` Production trên VPS

Trên VPS, tạo thư mục `/opt/taskflow` và đảm bảo `./exports` thuộc quyền sở hữu UID `1000` (`node` trong container):

```bash
sudo mkdir -p /opt/taskflow/deploy /opt/taskflow/exports
sudo chown -R <vps-user>:<vps-user> /opt/taskflow
sudo chown -R 1000:1000 /opt/taskflow/exports
```

Tạo file `/opt/taskflow/.env` trên VPS với mật khẩu và secret mạnh (có thể sinh chuỗi ngẫu nhiên bằng `openssl rand -hex 32`):

```dotenv
NODE_ENV=production
APP_PORT=3000
APP_DOMAIN=<domain-cua-ban>
APP_CORS_ORIGIN=https://<domain-cua-ban>

DATABASE_HOST=postgres
DATABASE_PORT=5432
DATABASE_USERNAME=taskflow
DATABASE_PASSWORD=<mat-khau-postgres-ngau-nhien-alphanumeric>
DATABASE_NAME=taskflow_db
DB_LOG_QUERIES=false

REDIS_HOST=redis
REDIS_PORT=6379
REDIS_PASSWORD=<mat-khau-redis-ngau-nhien-alphanumeric>

JWT_ACCESS_SECRET=<chuoi-ngau-nhien-toi-thieu-32-ky-tu>
JWT_ACCESS_EXPIRES_IN=15m
JWT_REFRESH_SECRET=<chuoi-ngau-nhien-khac-toi-thieu-32-ky-tu>
JWT_REFRESH_EXPIRES_IN=7d

EXPORT_DIR=/app/exports

# Tên repo viết thường, KHÔNG gồm tiền tố ghcr.io/
GHCR_IMAGE=<github-username>/<repo-name>
IMAGE_TAG=latest
```

> **Lưu ý:**
>
> - Giữ `APP_PORT=3000` vì `deploy/Caddyfile` reverse proxy tới `api:3000`.
> - Nên dùng chuỗi chữ và số (sinh qua `openssl rand -hex 24`) cho `DATABASE_PASSWORD` và `REDIS_PASSWORD` để không gặp lỗi escape ký tự đặc biệt khi Compose ghép `DATABASE_URL`.
> - `caddy:2-alpine` sẽ tự động xin và gia hạn chứng chỉ SSL/TLS Let's Encrypt cho `APP_DOMAIN` qua cổng `80` và `443`.

### 8.3. Cấu hình GitHub Actions CI/CD & Secrets

Workflow [`.github/workflows/ci-cd.yml`](./.github/workflows/ci-cd.yml) gồm 3 job chạy tuần tự:

1. **`verify`** (mọi `push` và `pull_request` vào `main`): Dựng `postgres:16-alpine` & `redis:7-alpine`, chạy `pnpm install --frozen-lockfile`, `prisma generate`, `lint`, `test`, `build`, `prisma migrate deploy`, và `test:e2e`.
2. **`publish`** (chỉ khi `push` vào `main`): Build `Dockerfile` (multi-stage non-root Option B) với Buildx + GHA cache và đẩy lên GHCR với 2 tag `:latest` và `:sha-<7-ky-tu>`.
3. **`deploy`** (chỉ khi `push` vào `main`, sau `publish`):
   - Nếu **chưa cấu hình secret `VPS_HOST`**, job tự động bỏ qua kèm thông báo (`::notice::`) để lần push đầu tiên không báo lỗi.
   - Khi đã cấu hình đủ Secrets, job dùng `scp` đẩy `docker-compose.yml`, `docker-compose.prod.yml`, `deploy/Caddyfile` lên VPS, đăng nhập `ghcr.io`, chạy `docker compose -f docker-compose.yml -f docker-compose.prod.yml pull api worker` và `up -d --no-build --remove-orphans` (luôn dùng `--no-build`), rồi kiểm tra `/api/v1/health` bên trong container `api`.

Vào repo GitHub -> **Settings -> Secrets and variables -> Actions -> New repository secret** và thêm:

| Secret        | Giá trị                                                                                                                         |
| :------------ | :------------------------------------------------------------------------------------------------------------------------------ |
| `VPS_HOST`    | IP public hoặc hostname của VPS                                                                                                 |
| `VPS_USER`    | Tên user SSH trên VPS (thuộc nhóm `docker`)                                                                                     |
| `VPS_SSH_KEY` | Private SSH key dùng riêng cho deploy (tạo bằng `ssh-keygen -t ed25519`, public key thêm vào `~/.ssh/authorized_keys` trên VPS) |
| `VPS_APP_DIR` | Đường dẫn thư mục deploy trên VPS (ví dụ `/opt/taskflow`; mặc định `/opt/taskflow` nếu để trống)                                |
| `VPS_PORT`    | _(Tùy chọn)_ Cổng SSH nếu VPS không dùng cổng `22`                                                                              |

### 8.4. Khởi tạo dữ liệu lần đầu & Kiểm tra Production

Sau khi pipeline `deploy` chạy xong lần đầu (container `api` đã tự chạy `prisma migrate deploy` khi khởi động):

```bash
# SSH vào VPS, nạp dữ liệu mẫu (lưu ý: tạo 500.000 tasks + 1.000.000 task_logs)
cd /opt/taskflow
docker compose -f docker-compose.yml -f docker-compose.prod.yml exec -T api npx tsx prisma/seed.ts

# Kiểm tra trạng thái container và HTTPS endpoint
docker compose -f docker-compose.yml -f docker-compose.prod.yml ps
curl -i https://<domain-cua-ban>/api/v1/health
```

Truy cập trên trình duyệt:

- `https://<domain-cua-ban>/` — Trang điều hướng chính
- `https://<domain-cua-ban>/slides.html` — Slide thuyết trình
- `https://<domain-cua-ban>/demo.html` — Giao diện Live Demo
- `https://<domain-cua-ban>/docs` — Swagger UI
