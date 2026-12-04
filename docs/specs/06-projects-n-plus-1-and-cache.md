# Spec 06 — Module Projects: Triệt tiêu lỗi N+1 Query & Redis Cache-Aside

## 1. Mục tiêu & Tư duy thiết kế

1. **Chống lỗi N+1 Query ở API danh sách dự án**: Khi lấy 20 dự án kèm thông tin người quản lý (`owner`) và tổng số công việc (`taskCount`), cách viết ngây thơ sẽ chạy 1 câu lấy dự án + 20 câu đếm `tasks` + 20 câu lấy `users` (= 41 câu SQL). Giải pháp chuẩn là gom gọn thành 1-2 câu truy vấn để thời gian phản hồi ổn định bất chấp số dự án tăng lên.
2. **Cache-Aside trên Redis cho API thống kê (`GET /api/v1/projects/:id/stats`)**: Đếm nhóm trạng thái (`TODO`, `IN_PROGRESS`, `DONE`) trên 150.000 công việc của Dự án #1 mỗi lần mở trang tốn khá nhiều tài nguyên DB. Ta lưu kết quả vào Redis với khóa `taskflow:project:stats:<projectId>` (TTL `60` giây) và gắn header `X-Cache: HIT | MISS` để chứng minh rõ ràng khi chạy Demo.
3. **Đảm bảo nhất quán dữ liệu (Cache Invalidation)**: Khi có công việc mới được tạo, đổi trạng thái hoặc bị xóa trong một dự án, hệ thống lập tức xóa khóa cache thống kê của dự án đó để lần đọc kế tiếp tự làm mới từ DB.

---

## 2. Cấu trúc File & Luồng đi dữ liệu

### Các file cần tạo

1. `src/modules/projects/projects.module.ts` (export `ProjectsService` để `TasksModule` gọi hàm xóa cache)
2. `src/modules/projects/projects.controller.ts`
3. `src/modules/projects/projects.service.ts`
4. `src/modules/projects/dto/create-project.dto.ts`
5. `src/modules/projects/dto/project-stats.dto.ts` (kiểu trả về cho Swagger / TypeScript)

### Luồng Cache-Aside & Tự động xóa Cache

```mermaid
flowchart LR
    REQ["GET /api/v1/projects/:id/stats"] --> RD{"Redis GET taskflow:project:stats:id"}
    RD -->|Có dữ liệu| HIT["Gắn Header X-Cache: HIT -> Trả JSON ngay (~1-3ms)"]
    RD -->|Không có / Lỗi Redis| MISS["Gắn Header X-Cache: MISS -> Query DB groupBy(status)"]
    MISS --> SET["Redis SETEX 60s -> Trả JSON"]
    MUT["POST/PATCH/DELETE task (Spec 07)"] -->|Sau khi DB commit| DEL["Redis DEL taskflow:project:stats:projectId"]
```

---

## 3. Khung hàm & Hướng dẫn tự code từng bước

### Bước 3.1. Tạo DTOs và `ProjectsController`

1. `CreateProjectDto`:
   - `name`: `@IsString()`, `@IsNotEmpty()`, `@MaxLength(150)`
   - `description`: `@IsOptional()`, `@IsString()`
2. `ProjectsController` (`@ApiTags('Projects')`, `@ApiBearerAuth()`, `@Controller('projects')`):
   - `@Roles(Role.ADMIN, Role.MANAGER) @Post()`: nhận `@Body() dto: CreateProjectDto`, `@CurrentUser() user: JwtPayload` -> gọi `projectsService.create(user.sub, dto)`.
   - `@Get()`: nhận tùy chọn `@Query('demoNPlus1') demoNPlus1?: string` (chỉ dùng cho lúc thuyết trình để bật so sánh trực tiếp N+1 vs Tối ưu nếu muốn) -> gọi `projectsService.findAllWithStats(demoNPlus1 === 'true')`.
   - `@Get(':id/stats')`: nhận `@Param('id', ParseIntPipe) id: number`, `@Res({ passthrough: true }) res: Response` (từ `express`) -> gọi `projectsService.getProjectStats(id)`, nhận cờ `{ stats, cacheStatus }` để gắn `res.setHeader('X-Cache', cacheStatus)` và trả về `stats`.

### Bước 3.2. Viết `ProjectsService` (`src/modules/projects/projects.service.ts`)

Khung các phương thức cần tự viết:

```ts
@Injectable()
export class ProjectsService {
  private buildStatsCacheKey(projectId: number): string {
    return `taskflow:project:stats:${projectId}`;
  }

  async create(ownerId: number, dto: CreateProjectDto) {
    // Tạo mới bản ghi trong bảng `projects` với ownerId = user hiện tại.
    // Dùng `include` hoặc `select` trả về thông tin project kèm owner cơ bản (id, fullName, email).
  }

  async findAllWithStats(simulateNPlus1 = false) {
    // [Nhánh đối chứng Seminar nếu simulateNPlus1 === true]:
    //   1. Gọi prisma.project.findMany() lấy 20 project.
    //   2. Dùng vòng lặp for / Promise.all gọi riêng prisma.user.findUnique() và prisma.task.count() cho từng project.
    //   -> Khi bật DB_LOG_QUERIES=true, terminal sẽ hiện 1 + 20 + 20 = 41 câu SQL!
    //
    // [Nhánh chuẩn Senior (mặc định)]:
    //   Gọi 1 lệnh prisma.project.findMany với:
    //   - `include: { owner: { select: { id: true, fullName: true, email: true } }, _count: { select: { tasks: true } } }`
    //   - `orderBy: { id: 'asc' }`
    //   Lưu ý: Kiểm tra log SQL của Prisma để thấy Prisma tối ưu việc lấy owner và đếm `_count` bằng JOIN/subquery gọn gàng, không lặp N+1.
    //   Chuẩn hóa object trả về: { id, name, description, createdAt, owner, taskCount: project._count.tasks }.
  }

  async getProjectStats(projectId: number): Promise<{
    stats: { projectId: number; total: number; byStatus: Record<TaskStatus, number> };
    cacheStatus: 'HIT' | 'MISS';
  }> {
    // Bước 1: Tạo cacheKey = this.buildStatsCacheKey(projectId).
    // Bước 2: Gọi `this.redisService.getJson(cacheKey)`. Nếu có dữ liệu -> trả ngay `{ stats: cached, cacheStatus: 'HIT' }`.
    // Bước 3: Nếu Cache Miss -> kiểm tra project tồn tại (`findUnique({ where: { id: projectId }, select: { id: true } })`).
    //         Không tồn tại -> ném AppException(ErrorCode.RESOURCE_NOT_FOUND, ..., 404).
    // Bước 4: Chạy `prisma.task.groupBy({ by: ['status'], where: { projectId }, _count: { _all: true } })`.
    // Bước 5: Ánh xạ kết quả thành { TODO: 0, IN_PROGRESS: 0, DONE: 0 } + tính `total`.
    // Bước 6: Gọi `this.redisService.setJson(cacheKey, stats, 60)` (TTL 60 giây).
    // Bước 7: Trả về `{ stats, cacheStatus: 'MISS' }`.
  }

  async invalidateProjectStatsCache(projectId: number): Promise<void> {
    // Gọi `await this.redisService.del(this.buildStatsCacheKey(projectId))`.
  }
}
```

### Bước 3.3. Đăng ký `ProjectsModule`

Import `ProjectsModule` vào `src/app.module.ts`, đồng thời `exports: [ProjectsService]` trong `ProjectsModule` để `TasksModule` (Spec 07) gọi `invalidateProjectStatsCache(projectId)` ngay khi dữ liệu task thay đổi.

---

## 4. Bẫy kỹ thuật & Điểm nhấn khi thuyết trình Seminar

1. **Bẫy N+1 ẩn trong `Promise.all(projects.map(...))`**: Nhiều dev thấy chạy song song `Promise.all` tưởng là nhanh, nhưng bản chất vẫn bắn `2N` câu query xuống PostgreSQL cùng một lúc -> chiếm sạch connection pool khi nhiều người dùng gọi đồng thời.
2. **Bẫy tải toàn bộ danh sách con chỉ để `.length`**: Nếu viết `include: { tasks: { select: { id: true } } }` rồi trả `project.tasks.length`, Prisma phải kéo 150.000 dòng ID từ PostgreSQL qua mạng lên RAM của Node.js chỉ để đếm! Luôn dùng `_count` hoặc `COUNT(*)` / `groupBy` ngay tại DB.
3. **Bẫy Cache không xóa khi dữ liệu đổi (Stale Cache) & Bẫy sập API khi Redis chết**:
   - Phải đặt lệnh xóa cache ở mọi điểm ghi (`POST /tasks`, `PATCH /tasks/:id/status`, `DELETE /tasks/:id`).
   - Khi Redis tạm dừng, `RedisService.getJson` phải bắt lỗi và trả `null` để hệ thống tự chuyển hướng đọc thẳng DB (Graceful Degradation) thay vì trả lỗi `500` cho người dùng.

---

## 5. Bài kiểm tra nghiệm thu chặng (Verification)

1. Đăng nhập lấy `accessToken` của `member@taskflow.local` và `admin@taskflow.local`.
2. **Kiểm tra RBAC của `POST /api/v1/projects`**:
   - Dùng token `MEMBER` gọi `POST /api/v1/projects` -> Mong đợi `403 AUTH_FORBIDDEN`.
   - Dùng token `ADMIN` hoặc `MANAGER` gọi `POST /api/v1/projects` -> Mong đợi `201 Created`.
3. **Kiểm tra N+1 (`GET /api/v1/projects`)**:
   - Bật `DB_LOG_QUERIES=true` tạm thời trong `.env` rồi khởi động lại API.
   - Gọi `GET /api/v1/projects` -> đếm số dòng query trong log terminal (tối đa 1–2 câu SQL).
   - Gọi `GET /api/v1/projects?demoNPlus1=true` -> thấy terminal nổ hàng chục câu SQL liên tiếp và header `X-Response-Time` tăng vọt.
4. **Kiểm tra Redis Cache (`GET /api/v1/projects/1/stats`)**:
   - Gọi lần 1: `curl -i -H "Authorization: Bearer $TOKEN" http://localhost:3000/api/v1/projects/1/stats` -> Header có `X-Cache: MISS`, `X-Response-Time` vài chục ms.
   - Gọi lần 2 ngay sau đó: Header có `X-Cache: HIT`, `X-Response-Time` giảm xuống còn ~1–3 ms.
   - Kiểm tra trực tiếp trong Redis: `docker compose exec redis redis-cli GET "taskflow:project:stats:1"`.
