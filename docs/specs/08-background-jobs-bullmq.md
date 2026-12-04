# Spec 08 — Background Jobs với BullMQ: Xuất CSV bất đồng bộ, Retry & Idempotency

## 1. Mục tiêu & Tư duy thiết kế

1. **Phản hồi tức thì (`202 Accepted`)**: Khi người dùng bấm xuất 150.000 công việc của Dự án #1 ra file CSV, API không được phép bắt kết nối HTTP chờ hàng chục giây (dễ bị timeout ở Nginx/trình duyệt). API chỉ đẩy 1 thông điệp nhỏ vào hàng đợi `task-export` trên Redis và trả ngay `202 Accepted` kèm `jobId`.
2. **Worker độc lập & Đọc theo luồng (Streaming Batch)**: Tiến trình `worker.ts` (đã tách ở Spec 02) nhận job, dùng vòng lặp Keyset (`where: { id: { gt: lastId } }`, `take: 2000`) đọc từng lô nhỏ từ PostgreSQL và ghi thẳng vào luồng file CSV bằng `fast-csv`, giúp RAM của Worker luôn giữ mức thấp dù xuất hàng trăm nghìn dòng.
3. **Cơ chế Retry và Chống sinh file trùng lặp (Idempotency)**: Cấu hình thử lại tự động `3` lần (giãn cách tăng dần theo cấp số nhân) khi lỗi tạm thời. Worker ghi vào file tạm `/app/exports/.tmp-<jobId>.csv` và chỉ đổi tên sang `/app/exports/tasks-<jobId>.csv` ở bước cuối cùng; nếu job bị chạy lại do sự cố giữa chừng, nó ghi đè sạch từ đầu lên file tạm đó thay vì tạo thêm bản sao hoặc file hỏng nửa chừng.

---

## 2. Cấu trúc File & Luồng đi dữ liệu

### Các file cần tạo và cập nhật

1. `src/modules/jobs/jobs.module.ts`
2. `src/modules/jobs/jobs.controller.ts`
3. `src/modules/jobs/jobs.service.ts`
4. `src/modules/jobs/dto/export-tasks.dto.ts`
5. `src/modules/jobs/processors/task-export.processor.ts`
6. Cập nhật `src/app.module.ts` (đăng ký `BullModule.forRootAsync(...)` + import `JobsModule` ở phía Producer)
7. Cập nhật `src/worker.module.ts` (đăng ký `BullModule.forRootAsync(...)` + `BullModule.registerQueue({ name: 'task-export' })` + `PrismaModule` + `TaskExportProcessor`)

### Luồng bất đồng bộ API -> Redis -> Worker -> File

```mermaid
sequenceDiagram
    participant C as Client
    participant API as API (main.ts)
    participant RD as Redis (BullMQ)
    participant WK as Worker (worker.ts)
    participant DB as PostgreSQL

    C->>API: POST /api/v1/tasks/export { projectId: 1 }
    API->>RD: queue.add('export-project-csv', { projectId, status, requestedBy })
    API-->>C: 202 Accepted { jobId, status: 'queued', statusUrl }

    RD->>WK: Kích hoạt TaskExportProcessor.process(job)
    loop Keyset Batch (take 2000, id > lastId)
        WK->>DB: SELECT batch tasks
        WK->>WK: Ghi luồng vào /app/exports/.tmp-<jobId>.csv + job.updateProgress(%)
    end
    WK->>WK: fs.rename(.tmp-<jobId>.csv -> tasks-<jobId>.csv)

    C->>API: GET /api/v1/jobs/:id
    API->>RD: queue.getJob(id)
    API-->>C: 200 OK { state: 'completed', progress: 100, result: { fileName, rowCount } }
```

---

## 3. Khung hàm & Hướng dẫn tự code từng bước

### Bước 3.1. Cấu hình `BullModule.forRootAsync`

Trong cả `AppModule` (API chỉ đẩy job) và `WorkerModule` (Worker kéo job về xử lý), cấu hình `BullModule.forRootAsync`:
- `inject: [ConfigService]`
- `useFactory: (config: ConfigService) => ({ connection: { host: config.get('redis.host'), port: config.get('redis.port') } })`
- Khai báo hàng đợi chuẩn: `BullModule.registerQueue({ name: 'task-export' })`.

Lưu ý: Không đăng ký `TaskExportProcessor` trong `AppModule`, chỉ đăng ký nó trong `WorkerModule` để đảm bảo tiến trình HTTP API không bao giờ tự chạy việc xuất CSV nặng nhọc.

### Bước 3.2. DTO và `JobsController` (`src/modules/jobs/jobs.controller.ts`)

1. `ExportTasksDto`:
   - `projectId`: `@IsInt()`, `@Min(1)`
   - `status`: `@IsOptional()`, `@IsEnum(TaskStatus)`
   - `simulateTransientError`: `@IsOptional()`, `@IsBoolean()` (dùng cho demo Retry: lần chạy 1 giả vờ lỗi mạng, lần retry 2 chạy thành công)
2. Routes trong `JobsController` (chú ý đặt ở prefix phù hợp để khớp đúng `demo.md`):
   - `@Post('tasks/export') @HttpCode(HttpStatus.ACCEPTED)`: nhận `@CurrentUser() user`, `@Body() dto: ExportTasksDto` -> trả `{ jobId, status: 'queued', statusUrl: '/api/v1/jobs/' + jobId }`.
   - `@Get('jobs/:id')`: nhận `@Param('id') id: string` -> gọi `jobsService.getJobStatus(id)`.

### Bước 3.3. `JobsService` (`src/modules/jobs/jobs.service.ts`)

```ts
export interface TaskExportJobData {
  projectId: number;
  status?: TaskStatus;
  requestedBy: number;
  simulateTransientError?: boolean;
}

@Injectable()
export class JobsService {
  constructor(
    @InjectQueue('task-export') private readonly exportQueue: Queue<TaskExportJobData>,
    private readonly prisma: PrismaService,
  ) {}

  async enqueueTaskExport(userId: number, dto: ExportTasksDto) {
    // Bước 1: Kiểm tra `project` có tồn tại trong DB không -> không thấy ném 404.
    // Bước 2: Tạo khóa chống trùng lặp (Idempotency Key) nếu muốn chặn spam cùng lúc,
    //         hoặc tạo jobId theo dạng `export-p${dto.projectId}-${dto.status ?? 'ALL'}-${Date.now()}` (hoặc hash cố định theo phút/tham số).
    //         Lưu ý: Nếu dùng jobId cố định theo `projectId + status` mà job cũ đang `waiting/active`, BullMQ tự chống đẩy trùng job thứ 2!
    // Bước 3: Gọi `this.exportQueue.add('export-project-csv', payload, { jobId, attempts: 3, backoff: { type: 'exponential', delay: 2000 }, removeOnComplete: { age: 3600 }, removeOnFail: { age: 86400 } })`.
    // Bước 4: Trả về `{ jobId: String(job.id), status: 'queued', statusUrl: `/api/v1/jobs/${job.id}` }`.
  }

  async getJobStatus(jobId: string) {
    // Bước 1: Gọi `const job = await this.exportQueue.getJob(jobId)`.
    // Bước 2: Nếu `!job` -> ném AppException(ErrorCode.RESOURCE_NOT_FOUND, 'Job not found', 404).
    // Bước 3: Gọi `const state = await job.getState()`.
    // Bước 4: Trả về `{ jobId: String(job.id), state, progress: job.progress, attemptsMade: job.attemptsMade, result: job.returnvalue ?? null, failedReason: job.failedReason ?? null }`.
  }
}
```

### Bước 3.4. `TaskExportProcessor` (`src/modules/jobs/processors/task-export.processor.ts`)

Kế thừa `WorkerHost` từ `@nestjs/bullmq` và gắn `@Processor('task-export')`:

```ts
@Processor('task-export')
export class TaskExportProcessor extends WorkerHost {
  private readonly logger = new Logger(TaskExportProcessor.name);

  async process(job: Job<TaskExportJobData>): Promise<{ fileName: string; filePath: string; rowCount: number }> {
    // Bước 1: Kiểm tra nếu `job.data.simulateTransientError && job.attemptsMade === 0`:
    //         Ném Error('Simulated transient failure on first attempt') để kiểm chứng BullMQ tự retry ở lần 2!
    // Bước 2: Chuẩn bị thư mục `exportDir` (tạo bằng `fs.mkdirSync(exportDir, { recursive: true })`).
    //         Định nghĩa `finalFileName = 'tasks-' + job.id + '.csv'`,
    //         `finalPath = path.join(exportDir, finalFileName)`,
    //         `tempPath = path.join(exportDir, '.tmp-' + job.id + '.csv')`.
    // Bước 3: (Idempotency) Nếu `finalPath` đã tồn tại từ trước và job được kích hoạt lại hợp lệ, có thể trả kết quả hoặc ghi đè sạch qua `tempPath`.
    //         Luôn mở WriteStream ghi vào `tempPath` (tự động ghi đè từ đầu nếu lần retry trước bị ngắt giữa chừng!).
    // Bước 4: Đếm tổng số dòng cần xuất (1 lần duy nhất lúc đầu ở Worker để tính % tiến độ `updateProgress`).
    // Bước 5: Tạo luồng `csvStream = format({ headers: ['id', 'projectId', 'assigneeId', 'title', 'priority', 'status', 'deadline', 'createdAt'] })` nối vào `writeStream`.
    // Bước 6: Vòng lặp Keyset Batching (`lastId = 0`, `BATCH_SIZE = 2000`):
    //         - Query `prisma.task.findMany({ where: { projectId, status, id: { gt: lastId } }, orderBy: { id: 'asc' }, take: 2000 })`.
    //         - Nếu mảng rỗng -> thoát vòng lặp.
    //         - Ghi từng dòng vào `csvStream.write(...)` (chú ý xử lý backpressure `drain` nếu stream đầy).
    //         - Cập nhật `lastId = batch[batch.length - 1].id` và gọi `await job.updateProgress(...)`.
    // Bước 7: Kết thúc `csvStream.end()`, chờ sự kiện `'finish'` của `writeStream`.
    // Bước 8: Gọi `await fs.promises.rename(tempPath, finalPath)` (thao tác nguyên tử trên hệ thống file).
    // Bước 9: Trả về `{ fileName: finalFileName, filePath: finalPath, rowCount: exportedCount }`.
  }
}
```

---

## 4. Bẫy kỹ thuật & Điểm nhấn khi thuyết trình Seminar

1. **Bẫy đẩy Job vào Redis TRƯỚC khi Transaction DB commit**: Nếu vừa gọi `tx.task.create(...)` xong bạn đã gọi ngay `queue.add(...)` khi hàm `$transaction` chưa kết thúc, Worker bên kia nhận tin chỉ sau 1-2 mili-giây và truy vấn DB sẽ nhận kết quả `null` vì dữ liệu chưa được commit! Nguyên tắc: chỉ đẩy job **sau khi** transaction đã hoàn tất.
2. **Bẫy nhét cả object lớn vào Redis Queue**: Không đẩy cả danh sách task hay object nặng vào payload của BullMQ. Chỉ đẩy `{ projectId, status }` để tiết kiệm RAM Redis và luôn đọc dữ liệu mới nhất từ PostgreSQL lúc Worker thực sự chạy.
3. **Bẫy dùng `OFFSET` khi xuất 150.000 dòng**: Ngay cả trong Worker chạy ngầm, nếu xuất CSV bằng `skip/take` tăng dần, càng về cuối tốc độ càng tụt thê thảm. Dùng Keyset `where: { id: { gt: lastId } }` giúp tốc độ xuất từ dòng 1 tới dòng 150.000 đều tăm tắp.
4. **Bẫy thiếu Idempotency khi Retry**: Nếu ghi thẳng vào file đích `tasks-<jobId>.csv` bằng chế độ append hoặc tên file gắn `Date.now()` bên trong `process()`, lần retry thứ 2 sẽ tạo ra 2 file hoặc 1 file bị nhân đôi dữ liệu ở đầu. Ghi vào `.tmp-<jobId>.csv` rồi `rename` ở cuối là kỹ thuật chuẩn sản phẩm.

---

## 5. Bài kiểm tra nghiệm thu chặng (Verification)

1. Bật cả `api` và `worker` (trên Docker Compose `docker compose up -d --build` hoặc 2 cửa sổ terminal `pnpm run start:dev` + `pnpm run start:worker:dev`).
2. **Kiểm tra API trả ngay `202 Accepted`**:
   ```bash
   curl -i -X POST http://localhost:3000/api/v1/tasks/export \
     -H "Authorization: Bearer $TOKEN" \
     -H "Content-Type: application/json" \
     -d '{"projectId":1}'
   ```
   Mong đợi: Phản hồi gần như tức thì (~5–15ms) với HTTP `202` và `jobId`.
3. **Theo dõi tiến độ qua `GET /api/v1/jobs/:id`**:
   Gọi liên tục cách 1 giây sẽ thấy `state` chuyển từ `active` (với `progress` tăng dần) sang `completed`, và file `./exports/tasks-<jobId>.csv` xuất hiện với đủ ~150.000 dòng (`wc -l exports/tasks-*.csv`).
4. **Kiểm tra Retry & Idempotency**:
   Gửi lại yêu cầu với `{"projectId":1,"status":"DONE","simulateTransientError":true}`. Xem log Worker thấy lần thử đầu báo lỗi, tự động đợi ~2 giây, chạy lại lần 2 thành công và chỉ tạo ra **duy nhất 1 file** sạch sẽ.
