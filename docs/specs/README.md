# TaskFlow API — Bộ Spec Hướng Dẫn Tự Code Chuẩn Senior Backend

Bộ tài liệu này hướng dẫn từng bước xây dựng hệ thống **TaskFlow API** từ con số 0 theo đúng yêu cầu của [demo.md](../../demo.md), phục vụ học hiểu sâu luồng xử lý Backend và thuyết trình Seminar.

## Quy ước tự code (Anti-Bloat Rules)

1. **Không copy-paste mù quáng**: Tài liệu chỉ cung cấp kiến trúc, đường đi dữ liệu, tên file, chữ ký hàm (input/output), các decorator bắt buộc và các bước logic bằng lời để bạn tự gõ phần thân hàm.
2. **Làm xong chặng nào, kiểm chứng chặng đó**: Cuối mỗi file Spec đều có mục **Verification** (lệnh chạy thử hoặc `curl` kiểm tra). Chỉ chuyển sang chặng tiếp theo khi bài kiểm tra của chặng hiện tại chạy đạt.
3. **Giữ đúng hợp đồng chung**: Không tự ý đổi tên bảng, tên trường, tiền tố đường dẫn (`/api/v1`), tên hàng đợi (`task-export`) hay khóa cache (`taskflow:project:stats:<projectId>`) giữa các file để các chặng khớp nhau 100%.

---

## Kiến trúc tổng quan hệ thống

Hệ thống dùng chung một mã nguồn NestJS nhưng tách thành 2 tiến trình độc lập khi chạy thật (`api` và `worker`) để việc xuất file CSV hàng trăm nghìn dòng không làm chậm các request HTTP.

```mermaid
flowchart LR
    C["Client / Swagger / curl"] --> API["API Process (src/main.ts :3000)"]
    API --> PG[("PostgreSQL 16 (5 bảng, 1.5M dòng)")]
    API --> RD[("Redis 7 (Cache + BullMQ)")]
    RD --> WK["Worker Process (src/worker.ts)"]
    WK --> PG
    WK --> FS["Shared Volume (/app/exports/*.csv)"]
```

---

## Lộ trình 9 chặng Spec

| Chặng | File Spec                                                                                | Nội dung chính                                                                                                  | Yêu cầu `demo.md` đáp ứng                               |
| :---- | :--------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------ |
| 01    | [01-init-and-packages.md](./01-init-and-packages.md)                                     | Khởi tạo NestJS bằng `pnpm`, cấu trúc thư mục, cài thư viện, kiểm tra biến môi trường lúc khởi động             | Tech stack NestJS + TypeScript, Validate cấu hình       |
| 02    | [02-docker-and-infra.md](./02-docker-and-infra.md)                                       | Viết `Dockerfile` multi-stage, `docker-compose.yml` cho Postgres, Redis, API và Worker tách rời                 | Chạy độc lập toàn hệ thống bằng 1 lệnh Docker           |
| 03    | [03-prisma-schema-and-seeding.md](./03-prisma-schema-and-seeding.md)                     | Thiết kế 5 bảng DB, chiến lược đặt Index và script nạp lô 500.000 `tasks` + 1.000.000 `task_logs`               | Thiết kế 5 bảng, Seeding 1.5M dòng không tràn RAM       |
| 04    | [04-common-configs-and-standards.md](./04-common-configs-and-standards.md)               | Cấu hình `PrismaModule`, `RedisModule`, `ValidationPipe`, `AllExceptionsFilter`, `ResponseTransformInterceptor` | Validate đầu vào, chuẩn hóa JSON, giấu lỗi 500          |
| 05    | [05-auth-and-rbac-module.md](./05-auth-and-rbac-module.md)                               | Đăng nhập JWT, xoay vòng Refresh Token, phát hiện dùng lại token cũ (Reuse Detection), Guard RBAC & Ownership   | 3 API Auth, bảo mật phiên, chặn 403 vượt quyền          |
| 06    | [06-projects-n-plus-1-and-cache.md](./06-projects-n-plus-1-and-cache.md)                 | Module Projects, xử lý N+1 query khi đếm số task, áp dụng Redis Cache-Aside và xóa cache tự động                | 3 API Projects, tránh N+1, Cache Miss vs Hit            |
| 07    | [07-tasks-pagination-and-transaction.md](./07-tasks-pagination-and-transaction.md)       | Module Tasks, phân trang sâu Keyset/Cursor trên 500k dòng, bọc `prisma.$transaction` ghi `task_logs`            | 4 API Tasks, phân trang sâu nhanh, Transaction rollback |
| 08    | [08-background-jobs-bullmq.md](./08-background-jobs-bullmq.md)                           | Module Jobs & Worker BullMQ, API xuất CSV trả ngay `202 Accepted`, stream theo lô, retry và chống trùng lặp     | 2 API Jobs, Worker độc lập, Idempotent export           |
| 09    | [09-query-optimization-and-seminar-demo.md](./09-query-optimization-and-seminar-demo.md) | Thực hành đo `EXPLAIN (ANALYZE, BUFFERS)` trước/sau Index trên 500k dòng và kịch bản chạy Live Demo             | Đối chứng Before/After, 4 tiêu chí nghiệm thu Seminar   |

---

## Danh sách 12 API tối thiểu + Healthcheck

Tiền tố chung toàn hệ thống: `/api/v1`

| Nhóm     | Method & Path                    | Quyền truy cập                                 | Spec phụ trách |
| :------- | :------------------------------- | :--------------------------------------------- | :------------- |
| System   | `GET /api/v1/health`             | Public                                         | Spec 04        |
| Auth     | `POST /api/v1/auth/login`        | Public                                         | Spec 05        |
| Auth     | `POST /api/v1/auth/refresh`      | Public (dùng Refresh Token)                    | Spec 05        |
| Auth     | `POST /api/v1/auth/logout`       | Đã đăng nhập                                   | Spec 05        |
| Projects | `POST /api/v1/projects`          | `ADMIN`, `MANAGER`                             | Spec 06        |
| Projects | `GET /api/v1/projects`           | Đã đăng nhập                                   | Spec 06        |
| Projects | `GET /api/v1/projects/:id/stats` | Đã đăng nhập                                   | Spec 06        |
| Tasks    | `POST /api/v1/tasks`             | `ADMIN`, `MANAGER`                             | Spec 07        |
| Tasks    | `GET /api/v1/tasks`              | Đã đăng nhập (`MEMBER` chỉ thấy việc của mình) | Spec 07        |
| Tasks    | `PATCH /api/v1/tasks/:id/status` | Đã đăng nhập (`MEMBER` chỉ sửa việc của mình)  | Spec 07        |
| Tasks    | `DELETE /api/v1/tasks/:id`       | `ADMIN`, `MANAGER`                             | Spec 07        |
| Jobs     | `POST /api/v1/tasks/export`      | Đã đăng nhập                                   | Spec 08        |
| Jobs     | `GET /api/v1/jobs/:id`           | Đã đăng nhập                                   | Spec 08        |
