import { HttpException, HttpStatus } from '@nestjs/common';
import { ErrorCode } from '../constants/error-codes.enum.js';

/**
 * Ngoại lệ nghiệp vụ chuẩn có kèm mã lỗi nội bộ (errorCode) và chi tiết lỗi (details).
 */
export class AppException extends HttpException {
  constructor(
    public readonly errorCode: ErrorCode,
    message: string,
    statusCode: HttpStatus,
    public readonly details?: unknown,
  ) {
    super({ errorCode, message, details }, statusCode);
  }
}
