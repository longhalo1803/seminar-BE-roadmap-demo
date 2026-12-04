# Spec 03 — Thiết kế Prisma Schema (5 bảng), Chiến lược Index & Seeding 1,5 triệu bản ghi

## 1. Mục tiêu & Tư duy thiết kế

1. **Lược đồ 5 bảng chặt chẽ**: Đáp ứng đúng yêu cầu của `demo.md` gồm `users`, `projects`, `tasks`, `task_logs`, và `refresh_tokens`, đặt tên bảng và cột trong PostgreSQL theo chuẩn `snake_case` (`@map`, `@@map`) trong khi code TypeScript giữ chuẩn `camelCase`.
2. **Chọn khóa chính `Int` tự tăng (`autoincrement()`)**: Khi chèn 500.000 `tasks` và 1.000.000 `task_logs`, khóa chính dạng số nguyên tăng tuần tự giúp cây B-Tree chèn nối tiếp vào cuối trang dữ liệu, tránh phân mảnh trang (page splitting) và tiết kiệm dung lượng Index hơn nhiều so với chuỗi `UUIDv4`.
3. **Chiến lược Index có chủ đích**: Đặt Index cho các khóa ngoại (vì PostgreSQL **không** tự tạo Index cho Foreign Key) và thiết kế Composite Index `idx_tasks_project_status_created_id` phục vụ cả lọc, sắp xếp và phân trang sâu.
4. **Seeding 1,5 triệu bản ghi không tràn RAM**: Dùng kỹ thuật nạp theo lô (`10.000` dòng/lần gọi `createMany`), sinh dữ liệu bằng vòng lặp thuần tốc độ cao thay vì gọi thư viện random nặng nề, và giải phóng bộ nhớ sau mỗi lô.

---

## 2. Cấu trúc File & Luồng đi dữ liệu

### Các file cần tạo và cập nhật

1. `prisma/schema.prisma`
2. `prisma/migrations/...` (tự sinh khi chạy `pnpm prisma migrate dev`)
3. `prisma/seed.ts`
4. Cập nhật `Dockerfile` (bỏ comment hoặc thêm bước copy `prisma/` và chạy `pnpm prisma generate`) và `docker-compose.yml` (chạy `npx prisma migrate deploy` trước khi khởi chạy `api`).

### Quan hệ giữa 5 bảng (ERD)

```mermaid
erDiagram
    users ||--o{ projects : "owns (owner_id)"
    users ||--o{ tasks : "assigned_to (assignee_id)"
    users ||--o{ task_logs : "changes (changed_by_id)"
    users ||--o{ refresh_tokens : "has sessions (user_id)"
    projects ||--o{ tasks : "contains (project_id)"
    tasks ||--o{ task_logs : "tracks history (task_id)"
```

---

## 3. Khung hàm & Hướng dẫn tự code từng bước

### Bước 3.1. Khởi tạo thư mục Prisma

Chạy lệnh sau nếu chưa có thư mục `prisma/`:

```bash
pnpm prisma init --datasource-provider postgresql
```

Đảm bảo trong `.env` (khi chạy migrate từ máy host) `DATABASE_URL` trỏ vào `localhost:5432` và container `postgres` đang chạy.

### Bước 3.2. Thiết kế `prisma/schema.prisma`

Khai báo `generator client` (mặc định `prisma-client-js`) và `datasource db` (`postgresql`), cùng 3 enum và 5 model với tên cột/bảng khớp 100% thiết kế dưới đây:

1. **Enums**:
   - `Role`: `ADMIN`, `MANAGER`, `MEMBER`
   - `TaskPriority`: `LOW`, `MEDIUM`, `HIGH`
   - `TaskStatus`: `TODO`, `IN_PROGRESS`, `DONE`
2. **Model `User`** (`@@map("users")`):
   - `id`: `Int @id @default(autoincrement())`
   - `email`: `String @unique`
   - `passwordHash`: `String @map("password_hash")`
   - `fullName`: `String @map("full_name")`
   - `role`: `Role @default(MEMBER)`
   - `createdAt`: `DateTime @default(now()) @map("created_at")`
   - `updatedAt`: `DateTime @updatedAt @map("updated_at")`
   - Quan hệ ngược tới `projects`, `assignedTasks`, `taskLogs`, `refreshTokens`.
3. **Model `RefreshToken`** (`@@map("refresh_tokens")`):
   - `id`: `Int @id @default(autoincrement())`
   - `userId`: `Int @map("user_id")` (FK tới `User`, `onDelete: Cascade`)
   - `tokenHash`: `String @unique @map("token_hash")` (lưu mã băm SHA-256 hex 64 ký tự)
   - `familyId`: `String @map("family_id")` (UUID nhóm các lần xoay vòng của cùng 1 phiên đăng nhập)
   - `isRevoked`: `Boolean @default(false) @map("is_revoked")`
   - `replacedByTokenId`: `Int? @map("replaced_by_token_id")`
   - `expiresAt`: `DateTime @map("expires_at")`
   - `createdAt`: `DateTime @default(now()) @map("created_at")`
   - Indexes bắt buộc:
     - `@@index([userId, isRevoked], map: "idx_refresh_tokens_user_revoked")`
     - `@@index([familyId], map: "idx_refresh_tokens_family")`
     - `@@index([expiresAt], map: "idx_refresh_tokens_expires")`
4. **Model `Project`** (`@@map("projects")`):
   - `id`: `Int @id @default(autoincrement())`
   - `name`: `String`
   - `description`: `String?`
   - `ownerId`: `Int @map("owner_id")` (FK tới `User`, `onDelete: Restrict`)
   - `createdAt`, `updatedAt`
   - Index bắt buộc: `@@index([ownerId], map: "idx_projects_owner")`
5. **Model `Task`** (`@@map("tasks")`):
   - `id`: `Int @id @default(autoincrement())`
   - `projectId`: `Int @map("project_id")` (FK tới `Project`, `onDelete: Cascade`)
   - `assigneeId`: `Int? @map("assignee_id")` (FK tới `User`, `onDelete: SetNull`)
   - `title`: `String`
   - `description`: `String?`
   - `priority`: `TaskPriority @default(MEDIUM)`
   - `status`: `TaskStatus @default(TODO)`
   - `deadline`: `DateTime?`
   - `createdAt`: `DateTime @default(now()) @map("created_at")`
   - `updatedAt`: `DateTime @updatedAt @map("updated_at")`
   - Indexes bắt buộc (đặt đúng tên `map` để Spec 09 gọi thẳng lệnh DROP/CREATE kiểm chứng `EXPLAIN`):
     - `@@index([projectId, status, createdAt(sort: Desc), id(sort: Desc)], map: "idx_tasks_project_status_created_id")`
     - `@@index([assigneeId, status], map: "idx_tasks_assignee_status")`
     - `@@index([createdAt(sort: Desc), id(sort: Desc)], map: "idx_tasks_created_id")`
6. **Model `TaskLog`** (`@@map("task_logs")`):
   - `id`: `Int @id @default(autoincrement())`
   - `taskId`: `Int @map("task_id")` (FK tới `Task`, `onDelete: Cascade`)
   - `changedById`: `Int @map("changed_by_id")` (FK tới `User`, `onDelete: Restrict`)
   - `oldStatus`: `TaskStatus @map("old_status")`
   - `newStatus`: `TaskStatus @map("new_status")`
   - `createdAt`: `DateTime @default(now()) @map("created_at")`
   - Index bắt buộc: `@@index([taskId, createdAt(sort: Desc)], map: "idx_task_logs_task_created")`

Chạy migration đầu tiên sau khi viết xong `schema.prisma`:

```bash
pnpm prisma migrate dev --name init_schema
```

### Bước 3.3. Thiết kế script `prisma/seed.ts` (500.000 `tasks` + 1.000.000 `task_logs`)

Yêu cầu thiết kế dữ liệu giả lập sát thực tế Demo:

- Băm trước 1 lần chuỗi mật khẩu chung `TaskFlow@123` bằng `bcrypt.hash(..., 10)` (tuyệt đối không hash lại 53 lần trong vòng lặp).
- Tạo **53 users**:
  - 3 tài khoản cố định dùng cho Demo Auth & RBAC:
    - `admin@taskflow.local` (`Role.ADMIN`)
    - `manager@taskflow.local` (`Role.MANAGER`)
    - `member@taskflow.local` (`Role.MEMBER`)
  - 50 tài khoản phụ `member1@taskflow.local` ... `member50@taskflow.local` (`Role.MEMBER`).
- Tạo **20 projects**:
  - Project #1 tên `"Core Platform Migration"` thuộc quyền `manager@taskflow.local`.
  - 19 project còn lại phân bổ cho Admin/Manager.
- Tạo **500.000 `tasks`** chia thành `50` lô, mỗi lô `BATCH_SIZE = 10_000` bản ghi:
  - Dồn **150.000 task đầu tiên** (`15` lô đầu) vào Project #1 để khi chạy thống kê, phân trang và xuất CSV trên Project #1 có tập dữ liệu đủ nặng để thấy chênh lệch hiệu năng.
  - Rải **350.000 task còn lại** vào các Project từ #2 đến #20.
  - Gán `assigneeId` xoay vòng qua danh sách ID của 51 `MEMBER` (đặc biệt đảm bảo `member@taskflow.local` được giao ít nhất vài nghìn task ở Project #1 để test phân trang/quyền của `MEMBER`).
  - Rải đều `status` (`TODO`, `IN_PROGRESS`, `DONE`) và `priority` (`LOW`, `MEDIUM`, `HIGH`).
  - Tính `createdAt` giảm dần hoặc lệch nhau đều 60 giây giữa các task trong khoảng 1 năm gần nhất để có hàng trăm nghìn mốc thời gian phục vụ phân trang sâu.
- Tạo **1.000.000 `task_logs`**:
  - Sau khi nạp xong 500.000 `tasks`, đọc dải `id` nhỏ nhất và lớn nhất (`SELECT MIN(id), MAX(id)`) hoặc dựa vào ID nối tiếp vừa tạo.
  - Lặp qua từng cụm `5.000` task (mỗi task sinh `2` bản ghi lịch sử chuyển trạng thái: ví dụ `TODO -> IN_PROGRESS` và `IN_PROGRESS -> DONE` => mỗi lô đúng `10.000` `task_logs`).
  - Gọi `prisma.taskLog.createMany({ data: logBatch })` tổng cộng `100` lần để đủ 1.000.000 dòng.

Khung hàm cần viết trong `prisma/seed.ts`:

```ts
const BATCH_SIZE = 10_000;
const TOTAL_TASKS = 500_000;

async function main(): Promise<void> {
  // Bước 1: Kiểm tra idempotency — đếm prisma.task.count(). Nếu đã >= TOTAL_TASKS thì log và thoát sớm.
  // Bước 2: Xóa sạch dữ liệu cũ theo thứ tự con -> cha (nếu seed lại từ đầu) hoặc truncate cascade nếu bảng rỗng 1 phần.
  // Bước 3: Băm mật khẩu mẫu 1 lần, tạo 3 user cố định + 50 member bằng createMany, rồi query lại danh sách ID.
  // Bước 4: Tạo 20 project bằng createMany, query lại danh sách project IDs.
  // Bước 5: Vòng lặp 50 lần x 10.000 task -> gọi prisma.task.createMany({ data: taskBatch }). In tiến độ mỗi 50.000 dòng.
  // Bước 6: Lấy toàn bộ task id (hoặc phân đoạn minId..maxId), chạy 100 lô x 10.000 log -> gọi prisma.taskLog.createMany({ data: logBatch }).
  // Bước 7: In tổng thời gian chạy và đóng kết nối prisma.$disconnect().
}
```

---

## 4. Bẫy kỹ thuật & Điểm nhấn khi thuyết trình Seminar

1. **Bẫy PostgreSQL không tự đánh Index cho khóa ngoại (Foreign Key)**: Khác với MySQL InnoDB, PostgreSQL chỉ tự tạo Index cho `PRIMARY KEY` và `UNIQUE`. Nếu không tự thêm `@@index([projectId, ...])`, câu lệnh `DELETE FROM projects` hoặc lọc task theo dự án sẽ quét toàn bộ 500.000 dòng (`Seq Scan`).
2. **Bẫy tràn bộ nhớ Node.js và giới hạn 65.535 tham số của PostgreSQL**:
   - Đẩy 500.000 object vào 1 mảng duy nhất có thể làm Node.js vượt giới hạn heap và chết vì `Out Of Memory`.
   - Giao thức wire protocol của PostgreSQL chỉ cho phép tối đa `65.535` bind parameter trong 1 câu `INSERT`. Với bảng `tasks` có ~7-8 cột cần điền, `10.000` dòng tạo ra ~80.000 tham số nếu Prisma truyền thẳng; nếu gặp lỗi vượt giới hạn tham số khi chạy thực tế, hãy giảm `BATCH_SIZE` xuống `5_000` dòng/lần gọi (`5_000 x 8 = 40.000 < 65.535`).
3. **Bẫy thứ tự cột trong Composite Index**: `idx_tasks_project_status_created_id` đặt 2 cột so sánh bằng (`project_id`, `status`) đứng **trước** 2 cột sắp xếp/khoảng (`created_at DESC`, `id DESC`). Nếu đảo ngược `created_at` lên đầu, Index trở nên vô dụng hoặc kém hiệu quả hẳn khi lọc theo `project_id`.
4. **Bẫy không chạy `pnpm prisma generate` trong Dockerfile**: Prisma sinh code TypeScript vào `node_modules/.prisma/client`. Hãy cập nhật `Dockerfile` để chạy `pnpm prisma generate` trước `pnpm run build`.

---

## 5. Bài kiểm tra nghiệm thu chặng (Verification)

1. Khởi động DB bằng Docker (nếu đã dừng) và chạy migration:
   ```bash
   docker compose up -d postgres redis
   pnpm prisma migrate dev --name init_schema
   ```
2. Chạy script nạp dữ liệu lớn và đo thời gian:
   ```bash
   time pnpm run prisma:seed
   ```
   Kết quả mong đợi: Chạy xong không lỗi OOM, không vượt parameter limit (thường mất khoảng 15–45 giây).
3. Kiểm tra chính xác số lượng bản ghi và danh sách Index trực tiếp trong PostgreSQL:
   ```bash
   docker compose exec postgres psql -U taskflow -d taskflow_db -c "
   SELECT 'users' AS tbl, COUNT(*) FROM users
   UNION ALL SELECT 'projects', COUNT(*) FROM projects
   UNION ALL SELECT 'tasks', COUNT(*) FROM tasks
   UNION ALL SELECT 'task_logs', COUNT(*) FROM task_logs;"
   ```
   Kết quả mong đợi: `users = 53`, `projects = 20`, `tasks = 500000`, `task_logs = 1000000`.
4. Kiểm tra các Index đã được tạo:
   ```bash
   docker compose exec postgres psql -U taskflow -d taskflow_db -c "\di idx_*"
   ```
