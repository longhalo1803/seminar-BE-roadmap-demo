import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { Request, Response } from 'express';
import { ZodValidationException } from 'nestjs-zod';
import { ZodError } from 'zod';
import { ErrorCode } from '../constants/error-codes.enum.js';
import { getQueryCount } from '../context/request-context.js';
import { AppException } from '../exceptions/app.exception.js';

/**
 * Bộ gom lỗi tập trung cho toàn bộ API.
 * Đảm bảo mọi lỗi đều trả đúng một khung JSON thống nhất:
 *   { success: false, statusCode, errorCode, message, details?, timestamp, path }
 * Đặc biệt: với lỗi 500 hoặc lỗi SQL bất ngờ, chỉ ghi log ở server,
 * tuyệt đối không lộ câu lệnh SQL hay stack trace ra ngoài client.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    let statusCode = HttpStatus.INTERNAL_SERVER_ERROR;
    let errorCode = ErrorCode.INTERNAL_SERVER_ERROR;
    let message = 'Internal server error';
    let details: unknown = undefined;

    if (exception instanceof ZodValidationException) {
      // Lỗi kiểm tra dữ liệu đầu vào từ Zod / nestjs-zod (400 Bad Request)
      statusCode = HttpStatus.BAD_REQUEST;
      errorCode = ErrorCode.VALIDATION_ERROR;
      message = 'Dữ liệu đầu vào không hợp lệ';

      const zodError = exception.getZodError();
      if (zodError instanceof ZodError) {
        details = zodError.issues.map((issue) => ({
          field: issue.path.join('.') || 'body',
          message: issue.message,
        }));
      }
    } else if (exception instanceof AppException) {
      statusCode = exception.getStatus();
      errorCode = exception.errorCode;
      message = exception.message;
      details = exception.details;
    } else if (exception instanceof HttpException) {
      statusCode = exception.getStatus();
      const res = exception.getResponse();

      if (typeof res === 'string') {
        message = res;
      } else if (typeof res === 'object' && res !== null) {
        const body = res as Record<string, unknown>;
        message =
          typeof body.message === 'string'
            ? body.message
            : Array.isArray(body.message)
              ? 'Dữ liệu đầu vào không hợp lệ'
              : exception.message;
        if (Array.isArray(body.message)) {
          details = body.message;
        }
      }

      errorCode = this.mapHttpStatusToErrorCode(statusCode);
    } else if (exception instanceof Prisma.PrismaClientKnownRequestError) {
      // Chuyển mã lỗi kỹ thuật của Prisma sang mã HTTP dễ hiểu, không lộ tên bảng/cột
      if (exception.code === 'P2002') {
        statusCode = HttpStatus.CONFLICT;
        errorCode = ErrorCode.RESOURCE_CONFLICT;
        message = 'Dữ liệu đã tồn tại trong hệ thống';
      } else if (exception.code === 'P2025') {
        statusCode = HttpStatus.NOT_FOUND;
        errorCode = ErrorCode.RESOURCE_NOT_FOUND;
        message = 'Không tìm thấy bản ghi yêu cầu';
      } else if (exception.code === 'P2003') {
        statusCode = HttpStatus.BAD_REQUEST;
        errorCode = ErrorCode.VALIDATION_ERROR;
        message = 'Tham chiếu khóa ngoại không hợp lệ';
      } else if (exception.code === 'P2024' || exception.code === 'P2028') {
        statusCode = HttpStatus.SERVICE_UNAVAILABLE;
        errorCode = ErrorCode.SERVICE_UNAVAILABLE;
        message = `Connection Pool đã cạn kết nối (${exception.code} timeout)`;
      }
    }

    const queryCount = getQueryCount();
    const safePath = (request.originalUrl || request.url || '').split('?')[0];

    // Lỗi 503 P2024 (cạn pool) ghi cảnh báo rõ ràng để quan sát trên terminal khi Demo
    if (
      statusCode === HttpStatus.SERVICE_UNAVAILABLE &&
      errorCode === ErrorCode.SERVICE_UNAVAILABLE
    ) {
      this.logger.warn(
        `<- ${request.method} ${safePath} ${statusCode} | SQL=${queryCount} | ${errorCode}: ${message}`,
      );
    } else if (statusCode >= HttpStatus.INTERNAL_SERVER_ERROR) {
      // Lỗi 5xx luôn ghi log đầy đủ ở server để debug, nhưng che giấu chi tiết khi trả về client
      this.logger.error(
        `[${request.method} ${safePath}] Unhandled exception`,
        exception instanceof Error ? exception.stack : String(exception),
      );
      message = 'Internal server error';
      details = undefined;
    } else {
      this.logger.warn(
        `<- ${request.method} ${safePath} ${statusCode} | SQL=${queryCount} | ${errorCode}: ${message}`,
      );
    }

    response.setHeader('X-Query-Count', String(queryCount));
    response.status(statusCode).json({
      success: false,
      statusCode,
      errorCode,
      message,
      ...(details !== undefined ? { details } : {}),
      timestamp: new Date().toISOString(),
      path: request.url,
    });
  }

  private mapHttpStatusToErrorCode(status: number): ErrorCode {
    switch (status) {
      case HttpStatus.BAD_REQUEST:
        return ErrorCode.VALIDATION_ERROR;
      case HttpStatus.UNAUTHORIZED:
        return ErrorCode.AUTH_TOKEN_INVALID;
      case HttpStatus.FORBIDDEN:
        return ErrorCode.AUTH_FORBIDDEN;
      case HttpStatus.NOT_FOUND:
        return ErrorCode.RESOURCE_NOT_FOUND;
      case HttpStatus.CONFLICT:
        return ErrorCode.RESOURCE_CONFLICT;
      default:
        return ErrorCode.INTERNAL_SERVER_ERROR;
    }
  }
}
