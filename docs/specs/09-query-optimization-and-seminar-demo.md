# Spec 09 — Thực hành Tối ưu Query (`EXPLAIN ANALYZE`) & Kịch bản Live Demo Seminar

## 1. Mục tiêu & Tư duy thiết kế

1. **Hoàn tất tiêu chí đối chứng `EXPLAIN ANALYZE` của `demo.md`**: Chứng minh bằng số liệu đo thật trên tập **500.000 dòng `tasks`** sự khác biệt giữa câu truy vấn chậm trước khi có Index (`Seq Scan` + `Sort`) và sau khi tối ưu (`Index Scan` không cần bước `Sort`).
2. **Hướng dẫn đọc các chỉ số cốt lõi trong `EXPLAIN (ANALYZE, BUFFERS)`**: Hiểu rõ sự khác nhau giữa `cost` (ước lượng) và `actual time` (thời gian thật), ý nghĩa của `Rows Removed by Filter`, `Buffers: shared hit/read`, bẫy quên nhân `loops`, và bẫy Cache ấm khi so sánh Before/After.
3. **Đóng gói kịch bản Live Demo Seminar mạch lạc**: Nối toàn bộ 4 tiêu chí nghiệm thu của `demo.md` thành một luồng trình diễn 3 phần (**Problem -> Solution -> Live Demo -> Q&A**) có thể reset sạch sẽ trước giờ thuyết trình.

---

## 2. Cấu trúc File & Luồng đi dữ liệu

### Tài liệu bổ trợ cần tạo ở chặng này

1. `README.md` (ở thư mục gốc dự án — hướng dẫn cài đặt, lệnh `docker compose up`, danh sách 3 tài khoản demo, các lệnh kiểm tra).
2. `docs/benchmark-explain.md` (lưu ảnh chụp hoặc raw text kết quả `EXPLAIN (ANALYZE, BUFFERS)` Before/After thu được trên máy bạn để nhúng vào Slide và PQA report).
3. Tùy chọn: file Postman Collection hoặc file `.http` (REST Client) chứa sẵn 12 request để bấm nhanh lúc Live Demo thay vì gõ tay.

### Luồng thực nghiệm đo EXPLAIN (Before -> After)

```mermaid
flowchart LR
    A["1. DROP INDEX idx_tasks_project_status_created_id"] --> B["2. ANALYZE tasks"]
    B --> C["3. Chạy EXPLAIN (ANALYZE, BUFFERS) lấy bản Before (Seq Scan + Sort)"]
    C --> D["4. CREATE INDEX CONCURRENTLY idx_tasks_project_status_created_id"]
    D --> E["5. ANALYZE tasks"]
    E --> F["6. Chạy lại EXPLAIN (ANALYZE, BUFFERS) lấy bản After (Index Scan)"]
```

---

## 3. Khung hàm & Hướng dẫn tự code từng bước

### Phần A. Bài Lab đo `EXPLAIN (ANALYZE, BUFFERS)` Before & After trên 500.000 dòng

Mở kết nối `psql` vào container PostgreSQL:

```bash
docker compose exec postgres psql -U taskflow -d taskflow_db
```

Câu truy vấn mục tiêu (đúng câu query phân trang `GET /api/v1/tasks` lọc theo Dự án #1 và trạng thái `IN_PROGRESS`):

```sql
EXPLAIN (ANALYZE, BUFFERS)
SELECT id, project_id, assignee_id, title, priority, status, created_at
FROM tasks
WHERE project_id = 1 AND status = 'IN_PROGRESS'
ORDER BY created_at DESC, id DESC
LIMIT 20;
```

**Bước A1 — Đo trạng thái TRƯỚC khi tối ưu (Before)**:
1. Xóa tạm thời 2 Index liên quan trên bảng `tasks` để mô phỏng lỗi dev quên đánh Index cho khóa ngoại:
   ```sql
   DROP INDEX IF EXISTS idx_tasks_project_status_created_id;
   DROP INDEX IF EXISTS idx_tasks_created_id;
   ANALYZE tasks;
   ```
2. Chạy câu `EXPLAIN (ANALYZE, BUFFERS)` ở trên **2 lần** (lần 1 để làm ấm bộ nhớ đệm hệ thống, ghi lại số đo ở **lần 2** cho công bằng về mặt RAM cache).
3. Ghi lại các chỉ số quan sát được:
   - Nút kế hoạch: `Parallel Seq Scan on tasks` hoặc `Seq Scan on tasks` + `Sort` (`top-N heapsort`).
   - `Rows Removed by Filter`: hàng trăm nghìn dòng bị đọc lên rồi vứt bỏ.
   - `Buffers: shared hit=... read=...`: hàng nghìn trang dữ liệu bị đọc.
   - `Execution Time`: thường dao động **~100 ms đến 300 ms** (tùy CPU/SSD).

**Bước A2 — Tạo Index tối ưu và Đo SAU khi tối ưu (After)**:
1. Chạy lệnh tạo lại Composite Index theo chuẩn không khóa ghi bảng (`CONCURRENTLY`):
   ```sql
   CREATE INDEX CONCURRENTLY idx_tasks_project_status_created_id
   ON tasks (project_id, status, created_at DESC, id DESC);

   CREATE INDEX CONCURRENTLY idx_tasks_created_id
   ON tasks (created_at DESC, id DESC);

   ANALYZE tasks;
   ```
2. Chạy lại đúng câu `EXPLAIN (ANALYZE, BUFFERS)` 2 lần và ghi lại số đo lần 2:
   - Nút kế hoạch: `Limit -> Index Scan using idx_tasks_project_status_created_id on tasks`.
   - Bước `Sort` **biến mất hoàn toàn** vì Index đã sắp xếp sẵn `created_at DESC, id DESC`!
   - `Buffers`: giảm xuống chỉ còn khoảng vài trang (`4-10` shared hit).
   - `Execution Time`: giảm xuống còn **< 0.5 ms** (nhanh hơn hàng trăm lần).

3. Lưu toàn bộ kết quả Before và After vào `docs/benchmark-explain.md`.

### Phần B. Viết `README.md` gốc & Kịch bản Live Demo Seminar (4 hạng mục nghiệm thu `demo.md`)

Tạo `README.md` ở thư mục gốc dự án gồm 4 phần gọn gàng:
1. Hướng dẫn chạy 1 lệnh: `docker compose up -d --build` + lệnh chạy seed: `docker compose exec api npx tsx prisma/seed.ts` (hoặc `pnpm run prisma:seed`).
2. Tài khoản Demo mặc định (`admin@taskflow.local`, `manager@taskflow.local`, `member@taskflow.local` — mật khẩu `TaskFlow@123`).
3. Đường dẫn Swagger UI (`http://localhost:3000/docs`) và vị trí file xuất CSV (`./exports/`).
4. Tóm tắt bảng kết quả đo Before/After (`EXPLAIN`, Cache Miss/Hit, Pagination Offset vs Cursor, N+1 Query Count).

**Trình tự bấm Live Demo 4 tiêu chí của `demo.md`:**

1. **Chặng Demo 1 — Docker & Hạ tầng độc lập**:
   - Chạy `docker compose ps` cho thấy 4 container `postgres`, `redis`, `api`, `worker` đều khỏe (`healthy`/`Up`).
   - Gọi `GET /api/v1/health` trả `200 OK` với JSON chuẩn `{ success: true, data: ... }` và header `X-Response-Time`.
2. **Chặng Demo 2 — Auth, RBAC, Reuse Detection & Validation**:
   - Gửi sai field `"role": "ADMIN"` vào `POST /api/v1/auth/login` -> chặn ngay `400 VALIDATION_ERROR`.
   - Login `member@taskflow.local` -> gọi `POST /api/v1/projects` -> chặn `403 AUTH_FORBIDDEN`.
   - Gọi `POST /api/v1/auth/refresh` lấy `refreshToken_2`, sau đó cố tình dùng lại `refreshToken_1` -> chặn `401 AUTH_TOKEN_REUSE_DETECTED`; thử dùng `refreshToken_2` tiếp theo -> bị khóa toàn bộ phiên (`401`).
3. **Chặng Demo 3 — N+1, Pagination & EXPLAIN ANALYZE**:
   - Đối chiếu `GET /api/v1/projects` (1–2 query) vs `?demoNPlus1=true` (41 query trong log).
   - Đối chiếu `GET /api/v1/tasks?projectId=1&mode=offset&page=7000` vs Keyset Cursor (`X-Response-Time` tụt từ hàng trăm ms xuống vài ms).
   - Chiếu màn hình `psql` kết quả `EXPLAIN (ANALYZE, BUFFERS)` Before (`Seq Scan` + `Sort`) và After (`Index Scan`).
4. **Chặng Demo 4 — Transaction, Redis Cache & Background Job**:
   - Gọi `GET /api/v1/projects/1/stats` lần 1 (`X-Cache: MISS`) -> lần 2 (`X-Cache: HIT`, ~1–2ms).
   - Gọi `PATCH /api/v1/tasks/1/status` với `simulateError: true` -> chứng minh rollback; gọi lại bình thường -> `task_logs` có dòng mới và gọi lại `/stats` thấy tự động `X-Cache: MISS` cập nhật số mới.
   - Gọi `POST /api/v1/tasks/export` cho `projectId: 1` -> nhận ngay `202 Accepted` trong ~10ms -> mở log Worker thấy chạy ngầm theo từng lô 2.000 dòng -> kiểm tra `GET /api/v1/jobs/:id` ra `completed` và mở file CSV trong `./exports/`.

---

## 4. Bẫy kỹ thuật & Điểm nhấn khi thuyết trình Seminar

1. **Checklist đọc `EXPLAIN (ANALYZE, BUFFERS)` tránh mất điểm trước Senior**:
   - `cost=0.43..25.10` là đơn vị chi phí nội bộ, **không phải mili-giây**; chỉ nhìn `actual time=...` và `Execution Time`.
   - Luôn kiểm tra số `loops=...` (vì thời gian thật của node là `actual time * loops`).
   - Nhắc đến `Heap Fetches` ở `Index Only Scan`: nếu vừa sửa nhiều dòng mà PostgreSQL chưa kịp chạy `VACUUM`, `Index Only Scan` vẫn phải ghé vào bảng chính kiểm tra độ khả dụng (visibility map).
2. **Bẫy chạy `CREATE INDEX` không có `CONCURRENTLY`**: Trên môi trường production thực tế, `CREATE INDEX` thường sẽ khóa ghi toàn bộ bảng `tasks` trong suốt thời gian đánh index. Luôn giải thích và dùng `CREATE INDEX CONCURRENTLY`.
3. **Kịch bản dự phòng (Backup Plan)**: Luôn chạy thử toàn bộ 4 chặng Demo từ đầu đến cuối ít nhất 1 lần trước buổi Seminar 1 ngày, chạy `FLUSHALL` trên Redis nếu cần demo lại `Cache MISS`, và chụp sẵn screenshot kết quả `EXPLAIN ANALYZE` vào `docs/benchmark-explain.md`.

---

## 5. Bài kiểm tra nghiệm thu chặng (Verification)

1. Reset sạch toàn bộ cụm Docker để kiểm tra tính chạy độc lập từ đầu:
   ```bash
   docker compose down -v
   docker compose up -d --build
   docker compose exec api npx tsx prisma/seed.ts
   ```
   (Hoặc chạy `pnpm run prisma:seed` từ host nếu đã mở cổng `5432`).
2. Chạy đủ 4 bài test của Chặng Demo 1 đến 4 không gặp lỗi `500` nào.
3. Kiểm tra lại toàn bộ file giao nộp theo `demo.md`:
   - Mã nguồn đầy đủ + `README.md` + `docs/benchmark-explain.md` + Swagger UI tại `/docs`.
   - `git status` sạch, không commit file `.env` hay các file lớn trong `exports/`.
