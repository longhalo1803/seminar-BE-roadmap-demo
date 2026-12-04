# Spec 05 — Module Auth & Phân quyền (JWT, Refresh Token Rotation, Reuse Detection & RBAC)

## 1. Mục tiêu & Tư duy thiết kế

1. **Cặp Token ngắn hạn & dài hạn**: `Access Token` (15 phút, xác thực không trạng thái qua JWT) đi kèm `Refresh Token` (7 ngày, lưu vết bản băm SHA-256 trong bảng `refresh_tokens` để có thể thu hồi bất kỳ lúc nào).
2. **Xoay vòng Refresh Token & Phát hiện dùng lại token cũ (Reuse Detection)**:
   - Mỗi lần gọi `/auth/refresh` hợp lệ, token cũ lập tức bị đánh dấu `isRevoked = true` và hệ thống cấp cặp token mới có cùng `familyId`.
   - Nếu kẻ gian (hoặc thiết bị cũ) gửi lại một Refresh Token **đã bị thu hồi** (`isRevoked = true`), hệ thống kết luận token đã bị rò rỉ, lập tức thu hồi **toàn bộ** phiên đăng nhập đang hoạt động của `userId` đó và trả `401 AUTH_TOKEN_REUSE_DETECTED`.
3. **Phân quyền 2 lớp (RBAC + Ownership)**:
   - Lớp 1 (`RolesGuard`): Kiểm tra vai trò (`ADMIN`, `MANAGER`, `MEMBER`) từ `@Roles(...)`.
   - Lớp 2 (Ownership trong Service — Spec 07): Với `MEMBER`, chỉ được xem và cập nhật trạng thái công việc được giao cho chính mình (`task.assigneeId === user.sub`). Vượt quyền trả `403 Forbidden`.

---

## 2. Cấu trúc File & Luồng đi dữ liệu

### Các file cần tạo

1. `src/common/decorators/public.decorator.ts` (`@Public()`)
2. `src/common/decorators/roles.decorator.ts` (`@Roles(...roles: Role[])`)
3. `src/common/decorators/current-user.decorator.ts` (`@CurrentUser()` lấy payload JWT từ `request.user`)
4. `src/common/guards/jwt-auth.guard.ts` (kế thừa `AuthGuard('jwt')`, bỏ qua nếu có `@Public()`)
5. `src/common/guards/roles.guard.ts` (đọc metadata `@Roles`, đối chiếu `request.user.role`, ném `AppException(ErrorCode.AUTH_FORBIDDEN, ..., 403)` nếu thiếu quyền)
6. `src/modules/auth/`:
   - `auth.module.ts`
   - `auth.controller.ts`
   - `auth.service.ts`
   - `strategies/jwt.strategy.ts`
   - `dto/login.dto.ts`
   - `dto/refresh-token.dto.ts`

### Luồng Refresh Token Rotation & Reuse Detection

```mermaid
flowchart TD
    REQ["POST /api/v1/auth/refresh (refreshToken)"] --> VER["Verify chữ ký JWT Refresh + băm SHA-256"]
    VER -->|Token sai/hết hạn| ERR1["401 AUTH_TOKEN_INVALID / EXPIRED"]
    VER -->|Tìm thấy record trong DB| CHK{"isRevoked == true?"}
    CHK -->|Có — PHÁT HIỆN REUSE!| REV["UPDATE refresh_tokens SET is_revoked=true WHERE user_id = record.userId"]
    REV --> ERR2["401 AUTH_TOKEN_REUSE_DETECTED"]
    CHK -->|Không — Hợp lệ| EXP{"expiresAt < now?"}
    EXP -->|Hết hạn| ERR1
    EXP -->|Còn hạn| TX["prisma.$transaction: tạo token mới (cùng familyId) + đánh dấu token cũ isRevoked=true, replacedByTokenId"]
    TX --> OK["200 OK: Access Token mới + Refresh Token mới"]
```

---

## 3. Khung hàm & Hướng dẫn tự code từng bước

### Bước 3.1. Tạo Decorators và Global Guards

1. Định nghĩa kiểu dữ liệu `JwtPayload`: `{ sub: number; email: string; role: Role }`.
2. `@Public()`: dùng `SetMetadata(IS_PUBLIC_KEY, true)`.
3. `@Roles(...roles: Role[])`: dùng `SetMetadata(ROLES_KEY, roles)`.
4. `@CurrentUser()`: dùng `createParamDecorator` đọc `ctx.switchToHttp().getRequest().user`.
5. `JwtAuthGuard`:
   - Trong `canActivate(context)`: dùng `Reflector` kiểm tra `IS_PUBLIC_KEY` trên handler hoặc class; nếu `true` thì trả `true` ngay, ngược lại gọi `super.canActivate(context)`.
   - Ghi đè `handleRequest(err, user, info)`: nếu `info?.name === 'TokenExpiredError'`, ném `AppException(ErrorCode.AUTH_TOKEN_EXPIRED, ..., 401)`; nếu thiếu `user` hoặc có `err`, ném `AppException(ErrorCode.AUTH_TOKEN_INVALID, ..., 401)`.
6. `RolesGuard`:
   - Trong `canActivate(context)`: đọc `ROLES_KEY` qua `Reflector`. Nếu route không gắn `@Roles` (mảng rỗng hoặc `undefined`) -> trả `true`.
   - Kiểm tra `user.role` có nằm trong danh sách yêu cầu không; nếu không -> ném `AppException(ErrorCode.AUTH_FORBIDDEN, 'Insufficient permissions', HttpStatus.FORBIDDEN)`.
7. **Đăng ký thứ tự Guard toàn cục trong `src/app.module.ts`**:
   - Khai báo `JwtAuthGuard` trước, `RolesGuard` sau trong mảng `providers` dưới token `APP_GUARD` để đảm bảo `request.user` luôn được giải mã trước khi `RolesGuard` kiểm tra vai trò.
   - Gắn `@Public()` cho `GET /api/v1/health` ở `AppController`.

### Bước 3.2. DTOs cho Auth

1. `LoginDto`:
   - `email`: `@IsEmail()`
   - `password`: `@IsString()`, `@MinLength(6)`
2. `RefreshTokenDto`:
   - `refreshToken`: `@IsString()`, `@IsNotEmpty()`

### Bước 3.3. `JwtStrategy` (`src/modules/auth/strategies/jwt.strategy.ts`)

- Kế thừa `PassportStrategy(Strategy, 'jwt')`.
- Cấu hình `ExtractJwt.fromAuthHeaderAsBearerToken()`, `ignoreExpiration: false`, `secretOrKey: configService.get<string>('jwt.accessSecret')`.
- Hàm `async validate(payload: JwtPayload): Promise<JwtPayload>` trả về nguyên `{ sub: payload.sub, email: payload.email, role: payload.role }`.

### Bước 3.4. `AuthService` (`src/modules/auth/auth.service.ts`)

Khung các phương thức cần tự viết:

```ts
@Injectable()
export class AuthService {
  private hashToken(rawToken: string): string {
    // Dùng crypto.createHash('sha256').update(rawToken).digest('hex')
  }

  async login(dto: LoginDto): Promise<AuthTokensResponse> {
    // Bước 1: Tìm user theo email. Nếu không có -> ném 401 AUTH_INVALID_CREDENTIALS.
    // Bước 2: Đối chiếu mật khẩu bằng bcrypt.compare(dto.password, user.passwordHash). Sai -> ném 401.
    // Bước 3: Sinh familyId = crypto.randomUUID(), ký Access Token (15m) và Refresh Token (7d, kèm jti = randomUUID).
    // Bước 4: Lưu bản băm SHA-256 của Refresh Token vào bảng `refresh_tokens` với `isRevoked: false`.
    // Bước 5: Trả về { accessToken, refreshToken, user: { id, email, fullName, role } }.
  }

  async refreshTokens(rawRefreshToken: string): Promise<AuthTokensResponse> {
    // Bước 1: Verify chữ ký Refresh Token bằng `jwtService.verifyAsync(rawRefreshToken, { secret: refreshSecret })`.
    //         Nếu lỗi chữ ký hoặc hết hạn -> ném 401 AUTH_TOKEN_INVALID / AUTH_TOKEN_EXPIRED.
    // Bước 2: Băm SHA-256 chuỗi `rawRefreshToken` -> tìm trong bảng `refresh_tokens` theo `tokenHash` (kèm thông tin `user`).
    //         Nếu không tồn tại trong DB -> ném 401 AUTH_TOKEN_INVALID.
    // Bước 3: REUSE DETECTION — Nếu `existing.isRevoked === true`:
    //         Chạy `prisma.refreshToken.updateMany({ where: { userId: existing.userId, isRevoked: false }, data: { isRevoked: true } })`
    //         Ném AppException(ErrorCode.AUTH_TOKEN_REUSE_DETECTED, ..., 401).
    // Bước 4: Kiểm tra `existing.expiresAt < new Date()` -> ném 401 AUTH_TOKEN_EXPIRED.
    // Bước 5: Sinh Access Token mới + Refresh Token mới (vẫn giữ `existing.familyId`).
    // Bước 6: Bọc `prisma.$transaction(async (tx) => ...)`:
    //         - Tạo record Refresh Token mới (lấy `newRecord.id`).
    //         - Cập nhật record cũ `isRevoked: true, replacedByTokenId: newRecord.id`.
    // Bước 7: Trả về cặp token mới.
  }

  async logout(
    userId: number,
    rawRefreshToken: string,
  ): Promise<{ message: string }> {
    // Bước 1: Băm SHA-256 `rawRefreshToken`, tìm trong DB thuộc `userId`.
    // Bước 2: Nếu tìm thấy, cập nhật `updateMany` thu hồi toàn bộ token có cùng `familyId` của user đó.
    // Bước 3: Trả về `{ message: 'Logged out successfully' }`.
  }
}
```

### Bước 3.5. `AuthController` (`src/modules/auth/auth.controller.ts`)

Khai báo `@ApiTags('Auth')` và 3 route:

1. `@Public() @Post('login') @HttpCode(HttpStatus.OK)` -> nhận `@Body() dto: LoginDto`.
2. `@Public() @Post('refresh') @HttpCode(HttpStatus.OK)` -> nhận `@Body() dto: RefreshTokenDto`.
3. `@ApiBearerAuth() @Post('logout') @HttpCode(HttpStatus.OK)` -> nhận `@CurrentUser() user: JwtPayload` và `@Body() dto: RefreshTokenDto`.

---

## 4. Bẫy kỹ thuật & Điểm nhấn khi thuyết trình Seminar

1. **Bẫy dùng `bcrypt` để băm Refresh Token**: Chuỗi JWT dài hơn 150 ký tự, nhưng `bcrypt` chỉ lấy **72 byte đầu tiên** (phần header giống hệt nhau ở mọi token!), chưa kể không thể tìm trực tiếp trong DB bằng `WHERE token_hash = ...` vì mỗi lần hash `bcrypt` sinh salt ngẫu nhiên. Vì Refresh Token đã có độ ngẫu nhiên cao (chứa UUID), dùng **SHA-256** là chuẩn xác để vừa bảo mật DB vừa tra cứu `O(1)` qua Unique Index.
2. **Bẫy thứ tự `APP_GUARD`**: Nếu đăng ký `RolesGuard` trước `JwtAuthGuard`, lúc `RolesGuard` chạy thì `request.user` vẫn đang là `undefined`, dẫn đến mọi request có `@Roles` đều bị trả `403`.
3. **Bẫy cấp 2 Refresh Token giống nhau trong cùng 1 giây**: Nếu `jwtService.sign` không kèm `jti: crypto.randomUUID()`, 2 lần gọi refresh trong cùng 1 giây với cùng payload có thể sinh chuỗi JWT y hệt nhau -> đụng lỗi `P2002` trùng `tokenHash` Unique.

---

## 5. Bài kiểm tra nghiệm thu chặng (Verification)

1. **Kiểm tra Validation chặn trường thừa (`role`)**:
   ```bash
   curl -s -X POST http://localhost:3000/api/v1/auth/login \
     -H "Content-Type: application/json" \
     -d '{"email":"member@taskflow.local","password":"TaskFlow@123","role":"ADMIN"}' | jq
   ```
   Mong đợi: HTTP `400`, `errorCode: "VALIDATION_ERROR"`, thông báo `"property role should not exist"`.
2. **Kiểm tra Login thành công**: Đăng nhập đúng `member@taskflow.local` / `TaskFlow@123`, lưu lại `accessToken` và `refreshToken_1`.
3. **Kiểm tra Refresh Token Rotation**: Gọi `POST /api/v1/auth/refresh` với `refreshToken_1` -> nhận được cặp mới và `refreshToken_2`.
4. **Kiểm tra Reuse Detection**: Cố tình gửi lại **`refreshToken_1`** một lần nữa lên `/api/v1/auth/refresh`.
   - Mong đợi: Nhận `401` với `errorCode: "AUTH_TOKEN_REUSE_DETECTED"`.
   - Kiểm chứng thêm: Gửi tiếp `refreshToken_2` (token hợp lệ mới tạo lúc nãy) -> cũng phải bị chặn `401` vì toàn bộ phiên của user đó đã bị thu hồi sạch!
5. Kiểm tra `GET /api/v1/auth/logout` (với một lần login mới): gọi xong thì Refresh Token của phiên đó không còn dùng để refresh được nữa.
