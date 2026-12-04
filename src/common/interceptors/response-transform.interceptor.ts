import {
  CallHandler,
  ExecutionContext,
  Injectable,
  Logger,
  NestInterceptor,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { map, Observable } from 'rxjs';
import { getQueryCount } from '../context/request-context.js';

export interface ApiSuccessResponse<T> {
  success: true;
  data: T;
  meta?: Record<string, unknown>;
}

const SENSITIVE_KEYS = new Set([
  'accessToken',
  'refreshToken',
  'password',
  'passwordHash',
]);

function summarizePayload(payload: unknown): string {
  if (payload === null || payload === undefined) return 'empty';
  if (Array.isArray(payload)) return `items=${payload.length}`;
  if (typeof payload === 'string') return payload.slice(0, 120);
  if (typeof payload !== 'object') return JSON.stringify(payload).slice(0, 120);

  const obj = payload as Record<string, unknown>;
  if ('data' in obj && 'meta' in obj) {
    const count = Array.isArray(obj.data) ? obj.data.length : 1;
    return `items=${count} meta=${JSON.stringify(obj.meta).slice(0, 90)}`;
  }

  const sanitized: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (SENSITIVE_KEYS.has(k)) {
      sanitized[k] = '[REDACTED]';
    } else if (Array.isArray(v)) {
      sanitized[k] = `[Array(${v.length})]`;
    } else if (v && typeof v === 'object') {
      sanitized[k] = '{...}';
    } else {
      sanitized[k] = v;
    }
  }
  const text = JSON.stringify(sanitized);
  return text.length > 140 ? `${text.slice(0, 137)}...` : text;
}

/**
 * Đóng khung toàn bộ kết quả thành công theo chuẩn { success: true, data, meta? }
 * đồng thời đo và gắn header `X-Response-Time`, `X-Query-Count` và ghi log response ngắn gọn trên terminal.
 */
@Injectable()
export class ResponseTransformInterceptor<T> implements NestInterceptor<
  T,
  ApiSuccessResponse<T>
> {
  private readonly logger = new Logger('API-RES');

  intercept(
    context: ExecutionContext,
    next: CallHandler<T>,
  ): Observable<ApiSuccessResponse<T>> {
    const startNs = process.hrtime.bigint();
    const http = context.switchToHttp();
    const request = http.getRequest<Request>();
    const response = http.getResponse<Response>();

    return next.handle().pipe(
      map((payload) => {
        const durationMs =
          Number(process.hrtime.bigint() - startNs) / 1_000_000;
        const queryCount = getQueryCount();
        response.setHeader('X-Response-Time', `${durationMs.toFixed(2)}ms`);
        response.setHeader('X-Query-Count', String(queryCount));
        if (!response.hasHeader('Cache-Control')) {
          response.setHeader('Cache-Control', 'no-store');
        }

        const rawUrl = request.originalUrl || request.url || '';
        const safePath = rawUrl.split('?')[0];
        const cacheHeader = response.getHeader('X-Cache');
        const cacheText =
          typeof cacheHeader === 'string' && cacheHeader.length > 0
            ? cacheHeader
            : '-';

        this.logger.log(
          `<- ${request.method} ${safePath} ${response.statusCode} | ${durationMs.toFixed(2)}ms | SQL=${queryCount} | Cache=${cacheText} | ${summarizePayload(payload)}`,
        );

        // Nếu Service trả về dạng { data, meta } (ví dụ API phân trang), tách riêng 2 khóa này
        if (
          payload !== null &&
          typeof payload === 'object' &&
          'data' in payload &&
          'meta' in payload
        ) {
          const paged = payload as unknown as {
            data: T;
            meta: Record<string, unknown>;
          };
          return {
            success: true,
            data: paged.data,
            meta: paged.meta,
          };
        }

        return {
          success: true,
          data: payload,
        };
      }),
    );
  }
}
