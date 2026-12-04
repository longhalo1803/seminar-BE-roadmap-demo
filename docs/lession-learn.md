---
## Bước 1: init project
	- cấu hình enum, code để khai báo, nhận diện các biến môi trường app, database_url, redis, jwt, ... từ process.env
	- import vào trong `app.module.ts` để app nhận diện các biến môi trường thông qua framework
	- bổ sung thêm script trong `package.json`
---

---

## Bước 2: khai báo docker

    (1) `Dockerfile`: Khởi tạo Docker Image cho code trong dự án (đóng gói code BE, giữ nguyên phiên bản thư viện hiện tại vào 1 image)
    - 4 tầng cơ bản: `base` (khởi tạo môi trường chung, để các stage sau kế thừa mà không cần phải cài lại từ đầu), `deps` (Tách riêng việc cài node_modules ra 1 stage riêng), `builder` (biên dịch Typescript thành Javascrippt (`dist/`)) và `runner` (Image hóa thành phẩm (lấy từ bước `builder`) trên Production)
    - lưu ý
    	+ ở tầng deps: `RUN pnpm install --frozen-lockfile` để đúng các package được khai báo ổn định
    	+ khai báo chuẩn đường đẫn của WORKDIR dựa trên thư mục dự án trong folder /dist
    (2) `docker-compose.yaml`: khai báo các image service của dự án
        + Trong file này, ta khai báo tất cả các service cần cho dự án. Với các database như postgres, redis, ta sử dụng các Docker Image có sẵn trong docker-hub hoặc cài trên mạng về
        + Khởi chạy theo thứ tự: service B muốn chạy thì phải đợi service A khởi chạy + check healthy thành công

---

---

## Bước 3: Thiết kế schema (Prisma) + nạp dữ liệu vào database

    (1) Thiết kế database schema (với Prisma)
        + Toàn bộ schema, các bảng trong schema đều được khai báo trong file schema.prisma
        + Mặc định trường hợp 1 database + 1 schema: khai báo bảng như bình thường
        + Trường hợp nhiều schema: khai báo biến `previewFeatures = ["multiSchema"]` trong `client` và array schema trong `datasource db`
            Ví dụ:
                ```prisma
                    datasource db {
                        provider = "postgresql"
                        url      = env("DATABASE_URL")
                        schemas  = ["auth", "work"] // Danh sách schema sẽ tạo trong taskflow_db
                    }
                ```
            Sau đó, với mỗi bảng cần gán cho từng schema riêng, ta gán thêm trường @@schema("") cho chúng để prisma nhận diện
            Ví dụ:
                ```prisma
                    model User {
                        id    Int    @id @default(autoincrement())
                        email String @unique
                        @@schema("auth")    // khai báo bảng 'users' cho schema 'auth'
                        @@map("users")
                    }

                    model Task {
                    id    Int    @id @default(autoincrement())
                    title String
                    @@schema("work")
                    @@map("tasks")
                    }
                ```
            Code SQL sẽ như thế này:
                ```sql
                    -- Tự tạo 2 schema bên trong database taskflow_db
                    CREATE SCHEMA IF NOT EXISTS "auth";
                    CREATE SCHEMA IF NOT EXISTS "work";

                    -- Tạo bảng vào đúng từng schema
                    CREATE TABLE "auth"."users" (
                        "id" SERIAL NOT NULL,
                        "email" TEXT NOT NULL,
                        CONSTRAINT "users_pkey" PRIMARY KEY ("id")
                    );

                    CREATE TABLE "work"."tasks" (
                        "id" SERIAL NOT NULL,
                        "title" TEXT NOT NULL,
                        CONSTRAINT "tasks_pkey" PRIMARY KEY ("id")
                    );
                ```

    (2) Nạp dữ liệu vào database
        -
    (3) Cấu hình `PrismaService`, `PrismaModule` để nạp vào `AppModule`

## Bước 4: Cấu hình toàn cục (RedisService, cấu hình ErrorCode, Bộ lọc lỗi tập trung, Chuẩn hóa Response trả về cho Client)

    (1) cấu hình `RedisService`, `RedisModule` để nạp vào `AppModule`
    (2) Cấu hình response chuẩn trả về cho Client

## Bước 5: Luồng đi của 1 Request (từ lúc Client gửi đi đến lúc BE trả về)

        Client gửi Request
            │
            ▼
        1. Middleware       ──(Lỗi)──► Trả lỗi
            │
            ▼
        2. Guards           ──(Chưa login: 401 / Sai quyền: 403)──► Exception Filter ──► Client
            │
            ▼
        3. Pipes            ──(Dữ liệu sai định dạng: 400)─────────► Exception Filter ──► Client
            │
            ▼
        4. Controller ──► Service (Xử lý & gọi DB)
            │
            ▼
        5. Interceptor (Đóng gói kết quả) ──► Trả Response về Client

## CI/CD:

A. Workflow – Khi nào CI/CD được kích hoạt?

```
name: CI/CD  // Đặt tên cho workflow

on:
  push: // chạy workflow khi có push
  pull_request:    // chạy workflow khi tạo hoặc cập nhật PR
    branches:
      - main    // chỉ chạy trên nhánh main
```

B. Permissions – Quyền truy cập

```
permissions:
  contents: read
```

Quy định quyền mà workflow được phép sử dụng.

- `contents: read`: Chỉ được đọc nội dung repository.
- `contents: read`: Được phép ghi Docker Image lên GitHub Container Registry.
- `packages: read`: Được phép tải Docker Image.

C. Concurrency – Tránh chạy CI/CD trùng lặp

```
concurrency:
  group: ${{ github.workflow }}-${{ github.ref }}
  cancel-in-progress: ${{ github.ref != 'refs/heads/main' }}
```

Nếu có 3 action được thực hiện cùng 1 lúc, Hủy workflow cũ và chạy workflow mới nhất => chỉ chạy 1 workflow
Giải thích:

- github.workflow: Tên workflow.
- github.ref: Nhánh hoặc ref đang chạy.
- cancel-in-progress: Có hủy workflow đang chạy hay không.

D. Job Verify – Kiểm tra ứng dụng
