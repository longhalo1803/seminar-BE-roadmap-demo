# Spec 04 — Cấu hình dùng chung: Database, Redis, Validation, Exception Filter & Response chuẩn

## 1. Mục tiêu & Tư duy thiết kế

1. **Dịch vụ dùng chung toàn cục (`@Global()`)**: Đóng gói `PrismaService` và `RedisService` vào 2 module toàn cục để mọi module nghiệp vụ (`Auth`, `Projects`, `Tasks`, `Jobs`) chỉ cần inject dùng ngay, quản lý đóng mở kết nối gọn gàng khi ứng dụng tắt (`enableShutdownHooks`).
2. **Làm sạch và chặn dữ liệu rác tại cửa ngõ**: Bật `ValidationPipe` toàn cục với `whitelist: true` và `forbidNonWhitelisted: true` để chặn ngay các trường lạ (ví dụ kẻ gian cố tình gửi kèm `"role": "ADMIN"` trong body) với mã `400 Bad Request`.
3. **Đồng nhất format JSON trả về cho cả Thành công và Lỗi**:
   - Thành công qua `ResponseTransformInterceptor`: `{ success: true, data, meta? }` kèm HTTP header `X-Response-Time: <ms>ms`.
   - Lỗi qua `AllExceptionsFilter`: `{ success: false, statusCode, errorCode, message, details?, timestamp, path }`. Mọi lỗi `500` bất ngờ hoặc lỗi SQL/Prisma chưa lường trước đều bị che giấu chi tiết nhạy cảm trước khi trả cho client.

---

## 2. Cấu trúc File & Luồng đi dữ liệu

### Các file cần tạo và cập nhật

1. `src/database/prisma.service.ts` & `src/database/prisma.module.ts`
2. `src/redis/redis.service.ts` & `src/redis/redis.module.ts`
3. `src/common/constants/error-codes.enum.ts`
4. `src/common/exceptions/app.exception.ts`
5. `src/common/filters/all-exceptions.filter.ts`
6. `src/common/interceptors/response-transform.interceptor.ts`
7. `src/app.controller.ts` (chuyển sang endpoint `GET /api/v1/health` kiểm tra sống cả Postgres và Redis)
8. `src/app.module.ts` & `src/main.ts`

### Thứ tự vòng đời Request trong NestJS

```mermaid
flowchart LR
    REQ["HTTP Request"] --> MW["Middleware"]
    MW --> GRD["Guards (Spec 05)"]
    GRD --> INT1["ResponseTransformInterceptor (bấm giờ)"]
    INT1 --> PIPE["Global ValidationPipe (lọc field thừa)"]
    PIPE --> CTRL["Controller -> Service"]
    CTRL -->|Thành công| INT2["Interceptor đóng gói {success: true, data} + X-Response-Time"]
    PIPE & GRD & CTRL -->|Ném lỗi| FLT["AllExceptionsFilter (chuẩn hóa JSON + giấu lỗi 500)"]
```

---

## 3. Khung hàm & Hướng dẫn tự code từng bước

### Bước 3.1. `PrismaModule` và `PrismaService`

Tạo `src/database/prisma.service.ts`:

- Kế thừa `PrismaClient` và cài đặt `OnModuleInit`, `OnModuleDestroy`.
- Inject `ConfigService` để kiểm tra `database.logQueries`. Nếu bật (`true`), truyền cấu hình `log: [{ emit: 'event', level: 'query' }]` vào `super(...)` và đăng ký listener `this.$on('query', ...)` để đếm/in câu SQL phục vụ demo N+1 ở Spec 06.
- Trong `onModuleInit()`: gọi `await this.$connect()`.
- Trong `onModuleDestroy()`: gọi `await this.$disconnect()`.

Tạo `src/database/prisma.module.ts` gắn `@Global()` và export `PrismaService`.

### Bước 3.2. `RedisModule` và `RedisService`

Tạo `src/redis/redis.service.ts`:

- Cài đặt `OnModuleDestroy`.
- Trong constructor, inject `ConfigService` lấy `redis.host`, `redis.port`, khởi tạo `private readonly client = new Redis({ host, port, maxRetriesPerRequest: 3 })` và gắn sự kiện `on('error', ...)` để log cảnh báo chứ không làm sập tiến trình Node.js khi Redis chập chờn.
- Khung các phương thức tiện ích cần tự viết:

```ts
export class RedisService implements OnModuleDestroy {
  getClient(): Redis;
  async getJson<T>(key: string): Promise<T | null>;
  async setJson(key: string, value: unknown, ttlSeconds: number): Promise<void>;
  async del(key: string): Promise<void>;
  async ping(): Promise<string>;
  async onModuleDestroy(): Promise<void>; // gọi this.client.quit()
}
```

Lưu ý khi viết `getJson` và `setJson`: bọc `try/catch` quanh lệnh gọi Redis để nếu Redis tạm mất kết nối, hàm trả về `null` (coi như Cache Miss) thay vì làm hỏng API đọc dữ liệu từ PostgreSQL.

Tạo `src/redis/redis.module.ts` gắn `@Global()` và export `RedisService`.

### Bước 3.3. Mã lỗi chuẩn (`error-codes.enum.ts`) và `AppException`

1. Trong `src/common/constants/error-codes.enum.ts`, định nghĩa enum `ErrorCode`:
   - `VALIDATION_ERROR = 'VALIDATION_ERROR'`
   - `AUTH_INVALID_CREDENTIALS = 'AUTH_INVALID_CREDENTIALS'`
   - `AUTH_TOKEN_EXPIRED = 'AUTH_TOKEN_EXPIRED'`
   - `AUTH_TOKEN_INVALID = 'AUTH_TOKEN_INVALID'`
   - `AUTH_TOKEN_REUSE_DETECTED = 'AUTH_TOKEN_REUSE_DETECTED'`
   - `AUTH_FORBIDDEN = 'AUTH_FORBIDDEN'`
   - `RESOURCE_NOT_FOUND = 'RESOURCE_NOT_FOUND'`
   - `RESOURCE_CONFLICT = 'RESOURCE_CONFLICT'`
   - `INTERNAL_SERVER_ERROR = 'INTERNAL_SERVER_ERROR'`
2. Trong `src/common/exceptions/app.exception.ts`, viết class `AppException extends HttpException` nhận `(errorCode: ErrorCode, message: string, statusCode: HttpStatus, details?: unknown)` để mọi Service khi ném lỗi nghiệp vụ đều gắn kèm mã `errorCode` nội bộ chuẩn xác.

### Bước 3.4. Bộ lọc lỗi tập trung (`src/common/filters/all-exceptions.filter.ts`)

Gắn decorator `@Catch()` (bắt tất cả ngoại lệ, không giới hạn loại):

```ts
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    // Bước 1: Lấy đối tượng ctx = host.switchToHttp(), response và request.
    // Bước 2: Khởi tạo giá trị mặc định: statusCode = 500, errorCode = ErrorCode.INTERNAL_SERVER_ERROR, message = 'Internal server error', details = undefined.
    // Bước 3: Kiểm tra nếu exception instanceof AppException -> lấy thẳng statusCode, errorCode, message, details.
    // Bước 4: Else nếu exception instanceof HttpException -> lấy statusCode và response body:
    //         - Nếu là lỗi từ ValidationPipe (status 400 và response.message là mảng), đặt errorCode = ErrorCode.VALIDATION_ERROR, details = response.message.
    //         - Ánh xạ các status phổ biến (401 -> AUTH_TOKEN_INVALID, 403 -> AUTH_FORBIDDEN, 404 -> RESOURCE_NOT_FOUND).
    // Bước 5: Else nếu exception instanceof Prisma.PrismaClientKnownRequestError:
    //         - Mã 'P2002' (trùng khóa unique) -> 409 Conflict, errorCode = RESOURCE_CONFLICT.
    //         - Mã 'P2025' (không tìm thấy bản ghi) -> 404 Not Found, errorCode = RESOURCE_NOT_FOUND.
    //         - Mã 'P2003' (lỗi khóa ngoại) -> 400 Bad Request, errorCode = VALIDATION_ERROR.
    // Bước 6: Nếu statusCode >= 500 -> gọi this.logger.error(...) ghi stack trace ở server, TUYỆT ĐỐI giữ nguyên message chung khi trả cho client.
    // Bước 7: Trả response.status(statusCode).json({ success: false, statusCode, errorCode, message, details, timestamp: new Date().toISOString(), path: request.url }).
  }
}
```

### Bước 3.5. Interceptor chuẩn hóa Response (`src/common/interceptors/response-transform.interceptor.ts`)

```ts
export interface ApiResponse<T> {
  success: true;
  data: T;
  meta?: Record<string, unknown>;
}

@Injectable()
export class ResponseTransformInterceptor<T> implements NestInterceptor<
  T,
  ApiResponse<T>
> {
  intercept(
    context: ExecutionContext,
    next: CallHandler,
  ): Observable<ApiResponse<T>> {
    // Bước 1: Lưu mốc thời gian bắt đầu bằng process.hrtime.bigint() hoặc Date.now().
    // Bước 2: Dùng RxJS pipe(map((payload) => ...)):
    //         - Tính thời gian xử lý (ms) và gắn header `X-Response-Time` vào HTTP response.
    //         - Hỗ trợ nếu Controller/Service trả về dạng { data, meta } thì giữ tách biệt `data` và `meta`; ngược lại bọc toàn bộ payload vào { success: true, data: payload }.
  }
}
```

### Bước 3.6. Cấu hình `src/main.ts`, `src/app.module.ts` và Healthcheck

1. Trong `src/app.module.ts`: import `PrismaModule` và `RedisModule` (bổ sung luôn vào `src/worker.module.ts`), đăng ký `AllExceptionsFilter` qua `APP_FILTER` và `ResponseTransformInterceptor` qua `APP_INTERCEPTOR` (hoặc đăng ký global trong `main.ts` — lưu ý nếu dùng `APP_FILTER` trong `AppModule` thì Filter có thể inject được các Dependency của NestJS).
2. Trong `src/app.controller.ts`, viết route `GET /health` gọi `prisma.$queryRaw\`SELECT 1\``và`redisService.ping()`để trả trạng thái`{ status: 'ok', postgres: 'up', redis: 'up' }`(nếu 1 trong 2 lỗi, trả`503 Service Unavailable`).
3. Trong `src/main.ts`:
   - Gọi `app.setGlobalPrefix('api/v1')`.
   - Gọi `app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true, transformOptions: { enableImplicitConversion: true } }))`.
   - Cấu hình Swagger bằng `DocumentBuilder().setTitle('TaskFlow API').setVersion('1.0').addBearerAuth().build()`, mount tại `/docs`.
   - Gọi `app.enableShutdownHooks()`.

---

## 4. Bẫy kỹ thuật & Điểm nhấn khi thuyết trình Seminar

1. **Bẫy Mass Assignment khi thiếu `forbidNonWhitelisted: true`**: Nếu chỉ bật `whitelist: true`, NestJS âm thầm gọt bỏ field thừa và cho qua. Khi bật thêm `forbidNonWhitelisted: true`, nếu người dùng cố tình gửi thêm `"role": "ADMIN"` lúc tạo dữ liệu hoặc đăng nhập, hệ thống lập tức chặn với lỗi `400 VALIDATION_ERROR` — đây là kịch bản demo trực tiếp trong Seminar.
2. **Bẫy lộ thông tin DB qua lỗi `500`**: Lỗi Prisma mặc định chứa tên bảng, tên cột và đoạn câu lệnh SQL. Bắt `PrismaClientKnownRequestError` và chuyển các lỗi chưa nhận diện thành thông báo chung ở `AllExceptionsFilter` giúp bảo mật hệ thống trước tấn công dò cấu trúc DB.
3. **Bẫy quên `transform: true` trên Query Params**: Mọi query trên URL (`?limit=20&projectId=1`) mặc định đều là `string`. Thiếu `transform: true` sẽ làm decorator `@IsInt()` báo lỗi liên tục dù người dùng truyền đúng số.

---

## 5. Bài kiểm tra nghiệm thu chặng (Verification)

1. Khởi chạy server dev:
   ```bash
   pnpm run start:dev
   ```
2. Kiểm tra Healthcheck và định dạng JSON thành công kèm header `X-Response-Time`:
   ```bash
   curl -i http://localhost:3000/api/v1/health
   ```
   Kết quả mong đợi: HTTP `200`, header có `X-Response-Time`, body có dạng `{"success":true,"data":{"status":"ok","postgres":"up","redis":"up"}}`.
3. Kiểm tra Swagger UI: mở trình duyệt vào `http://localhost:3000/docs` thấy giao diện Swagger hiển thị route `/api/v1/health` và nút `Authorize` Bearer JWT.
4. Kiểm tra `AllExceptionsFilter`: gọi một đường dẫn không tồn tại:
   ```bash
   curl -i http://localhost:3000/api/v1/not-exist
   ```
   Kết quả mong đợi: HTTP `404`, body có đủ `success: false`, `statusCode: 404`, `errorCode: "RESOURCE_NOT_FOUND"`, `timestamp`, `path`.
