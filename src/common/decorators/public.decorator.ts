import { SetMetadata } from '@nestjs/common';

export const IS_PUBLIC_KEY = 'isPublic';

/**
 * Đánh dấu route công khai (không cần gửi Access Token),
 * ví dụ: /auth/register, /auth/login, /auth/refresh, /health.
 */
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);
