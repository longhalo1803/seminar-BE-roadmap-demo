import { HttpStatus } from '@nestjs/common';
import { z } from 'zod';
import { ErrorCode } from '../../../common/constants/error-codes.enum.js';
import { AppException } from '../../../common/exceptions/app.exception.js';

const CursorPayloadSchema = z.object({
  createdAt: z.string().datetime(),
  id: z.number().int().positive(),
});

/**
 * Mã hóa mốc trang cuối (createdAt + id) thành chuỗi Base64URL gọn gàng cho Keyset Pagination.
 */
export function encodeTaskCursor(payload: {
  createdAt: Date;
  id: number;
}): string {
  const json = JSON.stringify({
    createdAt: payload.createdAt.toISOString(),
    id: payload.id,
  });
  return Buffer.from(json, 'utf8').toString('base64url');
}

/**
 * Giải mã và kiểm tra cursor bằng Zod; nếu chuỗi bị sửa sai sẽ trả 400 thay vì lỗi 500.
 */
export function decodeTaskCursor(cursor: string): {
  createdAt: Date;
  id: number;
} {
  try {
    const raw = Buffer.from(cursor, 'base64url').toString('utf8');
    const parsed = CursorPayloadSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) {
      throw new Error('Invalid cursor shape');
    }
    return {
      createdAt: new Date(parsed.data.createdAt),
      id: parsed.data.id,
    };
  } catch {
    throw new AppException(
      ErrorCode.VALIDATION_ERROR,
      'Giá trị cursor phân trang không hợp lệ',
      HttpStatus.BAD_REQUEST,
    );
  }
}
