import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

/**
 * Schema đăng ký tài khoản mới.
 * Dùng z.strictObject() để tự động từ chối mọi trường lạ không khai báo
 * (ví dụ kẻ gian cố gửi kèm "role": "ADMIN" sẽ bị chặn ngay với mã 400).
 */
export const RegisterSchema = z.strictObject({
  email: z.string().trim().email('Email không đúng định dạng').max(255),
  password: z
    .string()
    .min(6, 'Mật khẩu tối thiểu 6 ký tự')
    .max(100, 'Mật khẩu tối đa 100 ký tự'),
  fullName: z
    .string()
    .trim()
    .min(2, 'Họ tên tối thiểu 2 ký tự')
    .max(150, 'Họ tên tối đa 150 ký tự'),
});

export class RegisterDto extends createZodDto(RegisterSchema) {}

/**
 * Schema đăng nhập. Dùng strictObject để chặn các trường dư thừa.
 */
export const LoginSchema = z.strictObject({
  email: z.string().trim().email('Email không đúng định dạng'),
  password: z.string().min(1, 'Mật khẩu không được để trống'),
});

export class LoginDto extends createZodDto(LoginSchema) {}

/**
 * Schema làm mới token và đăng xuất.
 */
export const RefreshTokenSchema = z.strictObject({
  refreshToken: z.string().min(1, 'refreshToken không được để trống'),
});

export class RefreshTokenDto extends createZodDto(RefreshTokenSchema) {}
