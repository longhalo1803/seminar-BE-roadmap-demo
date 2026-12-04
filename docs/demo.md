_ĐẶC TẢ YÊU CẦU KỸ THUẬT: TASKFLOW API (BACKEND)_
_Mục tiêu:_ Xây dựng hệ thống Backend API Quản lý Công việc đáp ứng các tiêu chuẩn về hiệu năng DB, bảo mật xác thực, xử lý bất đồng bộ và đóng gói triển khai.

---

_1. TECH STACK & MÔI TRƯỜNG_
• _Framework:_ NestJS (TypeScript) hoặc Golang[cite: 1]
• _Database & ORM:_ PostgreSQL + Prisma / TypeORM (hoặc GORM / SQLC / pgx cho Go)[cite: 1]
• _Cache & Queue:_ Redis + BullMQ (hoặc thư viện queue tương đương trên nền Redis)[cite: 1]
• _Hạ tầng:_ Docker & Docker Compose (khởi chạy toàn bộ API, Worker, DB, Redis bằng 1 lệnh duy nhất)[cite: 1]

---

_2. YÊU CẦU DATABASE_
• _Thiết kế lược đồ tối thiểu 5 bảng:_
◦ `users`: Thông tin tài khoản, xác thực và vai trò (`ADMIN`, `MANAGER`, `MEMBER`).
◦ `projects`: Thông tin dự án và người sở hữu.
◦ `tasks`: Công việc thuộc dự án, người phụ trách, mức độ ưu tiên (`LOW`, `MEDIUM`, `HIGH`), trạng thái (`TODO`, `IN_PROGRESS`, `DONE`), deadline.
◦ `task_logs`: Lưu vết lịch sử thay đổi (ai sửa, giá trị cũ -> mới, thời gian).
◦ `refresh_tokens`: Quản lý trạng thái phiên đăng nhập để phục vụ thu hồi và xoay vòng token.
• _Seeding dữ liệu:_ Viết script tạo dữ liệu giả lập tối thiểu _500.000 bản ghi_ cho bảng `tasks` và _1.000.000 bản ghi_ cho bảng `task_logs` để test hiệu năng.

---

_3. YÊU CẦU CHỨC NĂNG & PHI CHỨC NĂNG_

_3.1. Xác thực & Phân quyền (Auth & RBAC)_
• Cấp phát cặp `Access Token` (ngắn hạn) và `Refresh Token` (dài hạn)[cite: 1].
• _Refresh Token Rotation:_ Mỗi lần làm mới sẽ vô hiệu hóa token cũ và cấp token mới. Phải phát hiện được hành vi tái sử dụng token cũ trái phép (Reuse Detection) để thu hồi toàn bộ phiên đăng nhập liên quan của user đó.
• _Phân quyền (RBAC & Ownership):_[cite: 1]
◦ `ADMIN` và `MANAGER`: Được tạo dự án mới và xóa công việc.
◦ `MEMBER`: Chỉ được xem và cập nhật trạng thái của công việc được giao cho chính mình.
◦ Trả về `403 Forbidden` nếu vượt quyền.

_3.2. Validate & Xử lý lỗi_
• Validate chặt chẽ toàn bộ đầu vào (Body, Query, Params) trước khi vào logic xử lý[cite: 1]. Tự động loại bỏ hoặc từ chối các field dư thừa không có trong định nghĩa API.
• _Chuẩn hóa Response:_ Thống nhất format JSON trả về cho cả thành công và lỗi[cite: 1]. Lỗi trả về đúng HTTP Status Code kèm mã lỗi nội bộ (`errorCode`) và message rõ ràng. Tuyệt đối không lộ stack trace hay câu lệnh SQL khi lỗi `500`.

_3.3. Transaction & Tối ưu Query_
• _Transaction:_ Cập nhật trạng thái task và ghi lịch sử vào `task_logs` phải nằm trong cùng một Transaction (lỗi 1 bước thì rollback toàn bộ)[cite: 1].
• _Tránh N+1 Query:_ API lấy danh sách dự án kèm người quản lý và số lượng task không được phát sinh lỗi N+1[cite: 1].
• _Phân trang:_ API `GET /tasks` phải hỗ trợ phân trang ổn định và đảm bảo tốc độ phản hồi nhanh ngay cả khi truy xuất ở trang dữ liệu sâu trên tập 500.000 bản ghi[cite: 1].

_3.4. Redis Cache_
• Áp dụng cache trên Redis cho API thống kê tổng quan của dự án (số lượng task theo từng trạng thái)[cite: 1].
• Đảm bảo nhất quán dữ liệu: Tự động làm mới hoặc vô hiệu hóa cache ngay khi có task được tạo mới, xóa hoặc đổi trạng thái trong dự án đó.

_3.5. Background Jobs_
• Xây dựng chức năng xuất danh sách task của một dự án ra file CSV[cite: 1].
• API tiếp nhận phải trả về ngay mã `202 Accepted` kèm `jobId` (không bắt client chờ xuất file xong).
• Worker chạy nền xử lý xuất file độc lập, có cơ chế retry khi lỗi tạm thời và đảm bảo không tạo ra dữ liệu/file trùng lặp nếu job bị chạy lại.

---

_4. DANH SÁCH API TỐI THIỂU_
• `POST /api/v1/auth/login` — Đăng nhập, lấy cặp token
• `POST /api/v1/auth/refresh` — Làm mới token (có Rotation)
• `POST /api/v1/auth/logout` — Đăng xuất, thu hồi token
• `POST /api/v1/projects` — Tạo dự án (`ADMIN`, `MANAGER`)
• `GET /api/v1/projects` — Danh sách dự án kèm tổng số task
• `GET /api/v1/projects/:id/stats` — Thống kê task theo trạng thái (Có Cache)
• `POST /api/v1/tasks` — Tạo công việc mới
• `GET /api/v1/tasks` — Danh sách công việc (Lọc & Phân trang)
• `PATCH /api/v1/tasks/:id/status` — Cập nhật trạng thái & ghi log (Transaction)
• `DELETE /api/v1/tasks/:id` — Xóa công việc (`ADMIN`, `MANAGER`)
• `POST /api/v1/tasks/export` — Tạo job nền xuất file CSV
• `GET /api/v1/jobs/:id` — Kiểm tra trạng thái job xuất file

---

_5. TIÊU CHÍ NGHIỆM THU & BÀN GIAO_
Bàn giao source code (kèm `README.md`, Postman Collection hoặc Swagger UI) và demo các hạng mục sau:

1. _Chạy độc lập:_ Khởi chạy toàn bộ hệ thống sạch sẽ qua Docker Compose[cite: 1].
2. _Đầy đủ luồng:_ Demo thành công luồng Login -> Refresh Token Rotation -> Chặn reuse token -> Phân quyền RBAC/Ownership -> Bắt lỗi Validate[cite: 1].
3. _Báo cáo tối ưu Query:_ Có ảnh chụp/log `EXPLAIN ANALYZE` của _01 query chậm_ trên tập 500.000 dòng, thể hiện rõ số đo thời gian và Execution Plan _trước và sau_ khi tối ưu[cite: 1].
4. _Kiểm chứng Cache & Job nền:_ Đo được chênh lệch tốc độ giữa Cache Miss vs Cache Hit (và tự động cập nhật khi đổi dữ liệu); chứng minh API export CSV phản hồi tức thì trong khi Worker chạy ngầm hoàn tất file[cite: 1].
