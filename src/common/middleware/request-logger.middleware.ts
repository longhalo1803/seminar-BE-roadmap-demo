import { Injectable, Logger, type NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { runWithRequestContext } from '../context/request-context.js';

/**
 * Ghi log ngắn gọn cho mỗi HTTP request sau khi trả phản hồi xong.
 * Tự động bỏ phần query string (?...) để tránh ghi lọt tham số nhạy cảm vào log.
 */
@Injectable()
export class RequestLoggerMiddleware implements NestMiddleware {
  private readonly logger = new Logger('HTTP');

  use(req: Request, res: Response, next: NextFunction): void {
    const startNs = process.hrtime.bigint();
    const rawUrl = req.originalUrl || req.url;
    const safePath = rawUrl.split('?')[0];

    res.on('finish', () => {
      const durationMs = Number(process.hrtime.bigint() - startNs) / 1_000_000;
      const line = `${req.method} ${safePath} ${res.statusCode} - ${durationMs.toFixed(2)}ms`;

      if (res.statusCode >= 500) {
        this.logger.error(line);
      } else if (res.statusCode >= 400) {
        this.logger.warn(line);
      } else {
        this.logger.log(line);
      }
    });

    runWithRequestContext(() => next());
  }
}
