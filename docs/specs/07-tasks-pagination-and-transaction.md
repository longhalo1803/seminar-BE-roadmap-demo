# Spec 07 — Module Tasks: Phân trang sâu trên 500.000 dòng & Transaction nguyên tử

## 1. Mục tiêu & Tư duy thiết kế

1. **Phân trang ổn định và nhanh ở trang sâu (Keyset / Cursor Pagination)**: Với 500.000 dòng `tasks`, phân trang kiểu truyền thống (`OFFSET 400000`) ép PostgreSQL phải đọc và vứt bỏ 400.000 dòng đầu trước khi trả 20 dòng cuối, chưa kể câu `COUNT(*)` tự động tốn phần lớn thời gian request. Keyset pagination dùng mốc `(createdAt, id)` của phần tử cuối trang trước để nhảy thẳng vào vị trí trên cây Index `idx_tasks_project_status_created_id`, giúp tốc độ trang cuối nhanh ngang trang đầu (<1–3ms).
2. **Bảo vệ dữ liệu bằng Interactive Transaction (`prisma.$transaction`)**: Cập nhật trạng thái công việc và ghi dấu lịch sử vào `task_logs` phải cùng thành công hoặc cùng hủy bỏ toàn bộ khi xảy ra lỗi.
3. **Phân quyền theo dữ liệu sở hữu (Row-level Ownership)**: `MEMBER` chỉ được xem danh sách việc giao cho chính mình (`GET /tasks`) và chỉ được đổi trạng thái việc của chính mình (`PATCH /tasks/:id/status`), vượt quyền lập tức nhận `403 AUTH_FORBIDDEN`.

---

## 2. Cấu trúc File & Luồng đi dữ liệu

### Các file cần tạo

1. `src/modules/tasks/tasks.module.ts` (import `ProjectsModule` để gọi `invalidateProjectStatsCache`)
2. `src/modules/tasks/tasks.controller.ts`
3. `src/modules/tasks/tasks.service.ts`
4. `src/modules/tasks/utils/cursor.util.ts` (mã hóa/giải mã Base64URL `{ createdAt, id }`)
5. `src/modules/tasks/dto/create-task.dto.ts`
6. `src/modules/tasks/dto/query-tasks.dto.ts`
7. `src/modules/tasks/dto/update-task-status.dto.ts`

### Luồng Atomic Transaction & Cache Invalidation

```mermaid
flowchart LR
    REQ["PATCH /api/v1/tasks/:id/status"] --> OWN{"Kiểm tra Ownership nếu là MEMBER"}
    OWN -->|Không phải assignee| F403["403 AUTH_FORBIDDEN"]
    OWN -->|Hợp lệ| TX["prisma.$transaction(async tx => ...)"]
    TX --> UPD["1. tx.task.update (đổi status)"]
    UPD --> LOG["2. tx.taskLog.create (ghi oldStatus -> newStatus)"]
    LOG -->|Lỗi ở bước 2| RB["Rollback sạch cả bước 1"]
    LOG -->|Commit thành công| DEL["3. Ngoài Transaction: Redis DEL stats cache"]
```

---

## 3. Khung hàm & Hướng dẫn tự code từng bước

### Bước 3.1. Viết `src/modules/tasks/utils/cursor.util.ts`

Định nghĩa kiểu `TaskCursorPayload = { createdAt: string; id: number }` và 2 hàm thuần:

```ts
export function encodeTaskCursor(payload: { createdAt: Date; id: number }): string {
  // Chuyển { createdAt: payload.createdAt.toISOString(), id: payload.id } thành JSON rồi mã hóa Base64URL.
}

export function decodeTaskCursor(cursor: string): { createdAt: Date; id: number } {
  // Giải mã Base64URL -> parse JSON -> kiểm tra `id` là số nguyên dương và `createdAt` là Date hợp lệ.
  // Nếu sai định dạng (người dùng tự sửa chuỗi bừa) -> ném AppException(ErrorCode.VALIDATION_ERROR, 'Invalid cursor', 400).
}
```

### Bước 3.2. Thiết kế các DTO cho `Tasks`

1. `CreateTaskDto`:
   - `projectId`: `@IsInt()`, `@Min(1)`
   - `assigneeId`: `@IsOptional()`, `@IsInt()`, `@Min(1)`
   - `title`: `@IsString()`, `@IsNotEmpty()`, `@MaxLength(200)`
   - `description`: `@IsOptional()`, `@IsString()`
   - `priority`: `@IsOptional()`, `@IsEnum(TaskPriority)`
   - `deadline`: `@IsOptional()`, `@IsDateString()`
2. `QueryTasksDto`:
   - `projectId`: `@IsOptional()`, `@IsInt()`, `@Min(1)`
   - `assigneeId`: `@IsOptional()`, `@IsInt()`, `@Min(1)`
   - `status`: `@IsOptional()`, `@IsEnum(TaskStatus)`
   - `priority`: `@IsOptional()`, `@IsEnum(TaskPriority)`
   - `cursor`: `@IsOptional()`, `@IsString()`
   - `limit`: `@IsOptional()`, `@IsInt()`, `@Min(1)`, `@Max(100)` (mặc định `20`)
   - `mode`: `@IsOptional()`, `@IsIn(['cursor', 'offset'])` (mặc định `'cursor'`; giữ nhánh `'offset'` để đo đối chứng tốc độ ở trang `25000` khi demo Seminar)
   - `page`: `@IsOptional()`, `@IsInt()`, `@Min(1)` (chỉ dùng khi `mode=offset`)
3. `UpdateTaskStatusDto`:
   - `status`: `@IsEnum(TaskStatus)`
   - `simulateError`: `@IsOptional()`, `@IsBoolean()` (tùy chọn nhỏ dùng để chứng minh Rollback khi demo Seminar — hoặc chỉ kích hoạt ở môi trường non-production)

### Bước 3.3. Viết `TasksController` (`src/modules/tasks/tasks.controller.ts`)

Gắn `@ApiTags('Tasks')`, `@ApiBearerAuth()`, `@Controller('tasks')`:
1. `@Roles(Role.ADMIN, Role.MANAGER) @Post()`: tạo task mới.
2. `@Get()`: lấy danh sách task kèm lọc & phân trang (nhận `@CurrentUser() user: JwtPayload` và `@Query() query: QueryTasksDto`).
3. `@Patch(':id/status')`: cập nhật trạng thái & ghi log (nhận `id: ParseIntPipe`, `dto`, `user`).
4. `@Roles(Role.ADMIN, Role.MANAGER) @Delete(':id')`: xóa task (nhận `id: ParseIntPipe`).

### Bước 3.4. Viết `TasksService` (`src/modules/tasks/tasks.service.ts`)

```ts
@Injectable()
export class TasksService {
  async create(dto: CreateTaskDto) {
    // Bước 1: Kiểm tra `project` tồn tại (và `assignee` tồn tại nếu có `assigneeId`). Không thấy -> 404.
    // Bước 2: Tạo task bằng `prisma.task.create`.
    // Bước 3: Gọi `await this.projectsService.invalidateProjectStatsCache(task.projectId)`.
    // Bước 4: Trả về task vừa tạo.
  }

  async findAll(user: JwtPayload, query: QueryTasksDto) {
    // Bước 1: Xây dựng điều kiện `where` (Prisma.TaskWhereInput):
    //         - Nếu `user.role === Role.MEMBER`:
    //             + Nếu `query.assigneeId` được truyền mà `!== user.sub` -> ném 403 AUTH_FORBIDDEN.
    //             + Ép `where.assigneeId = user.sub`.
    //         - Ngược lại (`ADMIN`/`MANAGER`), nếu có `query.assigneeId` thì gán vào `where`.
    //         - Gán tiếp `projectId`, `status`, `priority` nếu có.
    // Bước 2: Nếu `query.mode === 'offset'`:
    //         - Tính `skip = ((query.page ?? 1) - 1) * limit`.
    //         - Chạy `prisma.task.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip, take: limit })`.
    //         - (Có thể tách nhánh đếm `count` riêng để thấy sự khác biệt khi trang sâu).
    // Bước 3: Nhánh chuẩn `cursor` (mặc định):
    //         - Nếu có `query.cursor`: giải mã thành `{ createdAt, id }`, ghép thêm điều kiện Keyset vào `where.AND`:
    //           `OR: [{ createdAt: { lt: cursor.createdAt } }, { createdAt: cursor.createdAt, id: { lt: cursor.id } }]`
    //         - Truy vấn `take: limit + 1` (lấy dư 1 dòng để biết còn trang sau không, KHÔNG chạy COUNT(*)).
    //         - OrderBy bắt buộc gồm 2 cột: `[{ createdAt: 'desc' }, { id: 'desc' }]`.
    //         - Nếu `rows.length > limit`: `hasNextPage = true`, cắt bỏ phần tử dư; `nextCursor = encodeTaskCursor(items[items.length - 1])`.
    //         - Trả về `{ data: items, meta: { limit, hasNextPage, nextCursor } }`.
  }

  async updateStatus(taskId: number, user: JwtPayload, dto: UpdateTaskStatusDto) {
    // Bước 1: Gọi `prisma.$transaction(async (tx) => { ... })`:
    //         a. Đọc task hiện tại bằng `tx.task.findUnique({ where: { id: taskId } })`. Không có -> 404.
    //         b. Nếu `user.role === Role.MEMBER && existing.assigneeId !== user.sub` -> ném 403 AUTH_FORBIDDEN.
    //         c. Nếu `existing.status === dto.status` -> trả luôn task hiện tại (không cần ghi log thừa).
    //         d. Cập nhật bằng `tx.task.update({ where: { id: taskId }, data: { status: dto.status } })`.
    //         e. Nếu `dto.simulateError` là true -> ném lỗi thử nghiệm để chứng minh `tx.task.update` ở bước (d) tự động Rollback!
    //         f. Ghi lịch sử bằng `tx.taskLog.create({ data: { taskId, changedById: user.sub, oldStatus: existing.status, newStatus: dto.status } })`.
    //         g. Trả về task sau cập nhật từ trong transaction.
    // Bước 2: CHỈ SAU KHI `$transaction` kết thúc thành công (đã COMMIT xong):
    //         Gọi `await this.projectsService.invalidateProjectStatsCache(updatedTask.projectId)`.
    // Bước 3: Trả về `updatedTask`.
  }

  async remove(taskId: number) {
    // Bước 1: Kiểm tra task tồn tại, nếu không -> 404.
    // Bước 2: Xóa bằng `prisma.task.delete({ where: { id: taskId } })`.
    // Bước 3: Gọi `await this.projectsService.invalidateProjectStatsCache(deleted.projectId)`.
  }
}
```

---

## 4. Bẫy kỹ thuật & Điểm nhấn khi thuyết trình Seminar

1. **Bẫy sắp xếp theo cột không duy nhất khi phân trang**: Nếu chỉ viết `ORDER BY created_at DESC`, khi nhiều task tạo trong cùng mili-giây (ví dụ khi seed hoặc tạo hàng loạt), PostgreSQL không đảm bảo thứ tự giữa các lần gọi -> trang 2 sẽ bị lặp lại dòng của trang 1 hoặc bỏ sót dòng. Phải luôn kẹp thêm cột duy nhất làm mốc phụ: `ORDER BY created_at DESC, id DESC`.
2. **Bẫy dùng `this.prisma` thay vì `tx` bên trong `$transaction`**: Nếu trong thân `prisma.$transaction(async (tx) => ...)` bạn lỡ gọi `this.prisma.taskLog.create(...)`, câu lệnh đó sẽ chạy trên một kết nối riêng **nằm ngoài** transaction -> khi bước sau lỗi, dữ liệu ở `task_logs` không bị rollback.
3. **Bẫy gọi Redis hoặc mạng ngoài ở bên trong Transaction**: Luôn đặt lệnh `invalidateProjectStatsCache` **sau** khi `await this.prisma.$transaction(...)` trả về. Giữ transaction mở trong khi chờ mạng ngoài (Redis, email, HTTP) sẽ khóa dòng dữ liệu và giữ kết nối DB rất lâu.
4. **Bẫy câu `COUNT(*)` ẩn**: Việc không đếm tổng số dòng trên màn hình cuộn danh sách 500.000 dòng (chỉ dùng `take: limit + 1`) là bí quyết giữ tốc độ API dưới vài mili-giây.

---

## 5. Bài kiểm tra nghiệm thu chặng (Verification)

1. **Kiểm tra Ownership (`403 Forbidden`)**:
   - Dùng token `MEMBER` gọi `GET /api/v1/tasks?assigneeId=1` (ID của admin) -> Mong đợi `403 AUTH_FORBIDDEN`.
   - Dùng token `MEMBER` gọi `PATCH /api/v1/tasks/:id/status` lên 1 task không phải của mình -> Mong đợi `403 AUTH_FORBIDDEN`.
2. **Kiểm tra Transaction Rollback + Cache Invalidation**:
   - Đọc `GET /api/v1/projects/1/stats` lần 1 (`MISS`), lần 2 (`HIT`).
   - Gọi `PATCH /api/v1/tasks/1/status` với `{ "status": "DONE", "simulateError": true }` -> Nhận lỗi, kiểm tra bảng `tasks` thấy status của task #1 **không bị đổi**, bảng `task_logs` không thêm dòng rác.
   - Gọi lại `PATCH /api/v1/tasks/1/status` với `{ "status": "DONE" }` -> Thành công `200`, kiểm tra `task_logs` thấy có dòng mới, gọi lại `GET /api/v1/projects/1/stats` thấy `X-Cache: MISS` và số đếm đã cập nhật chính xác!
3. **Kiểm tra tốc độ phân trang sâu trên 500.000 dòng**:
   - Gọi `GET /api/v1/tasks?projectId=1&mode=offset&page=7000&limit=20` -> quan sát `X-Response-Time` (thường chậm hàng chục đến hàng trăm ms).
   - Gọi `GET /api/v1/tasks?projectId=1&limit=20` lấy `nextCursor` rồi đi tiếp -> `X-Response-Time` chỉ vài ms.
