import { EventEmitter } from 'node:events';
import type { Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { RequestLoggerMiddleware } from './request-logger.middleware.js';

describe('RequestLoggerMiddleware', () => {
  it('logs method, path without query string, status code, and duration on finish', () => {
    const middleware = new RequestLoggerMiddleware();
    const logger = (middleware as unknown as { logger: { log: () => void; warn: () => void; error: () => void } }).logger;
    const logSpy = vi.spyOn(logger, 'log').mockImplementation(() => undefined);
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

    const req = {
      method: 'GET',
      originalUrl: '/api/v1/tasks?cursor=secretCursor&limit=20',
      url: '/tasks?cursor=secretCursor',
    } as Request;
    const res = Object.assign(new EventEmitter(), { statusCode: 200 }) as unknown as Response;
    const next = vi.fn();

    middleware.use(req, res, next);
    expect(next).toHaveBeenCalledOnce();

    res.emit('finish');
    expect(logSpy).toHaveBeenCalledOnce();
    expect(logSpy.mock.calls[0]?.[0]).toMatch(/^GET \/api\/v1\/tasks 200 - \d+\.\d{2}ms$/);
    expect(logSpy.mock.calls[0]?.[0]).not.toContain('secretCursor');
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('uses warn for 4xx responses and error for 5xx responses', () => {
    const middleware = new RequestLoggerMiddleware();
    const logger = (middleware as unknown as { logger: { warn: () => void; error: () => void } }).logger;
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const errorSpy = vi.spyOn(logger, 'error').mockImplementation(() => undefined);

    const res403 = Object.assign(new EventEmitter(), { statusCode: 403 }) as unknown as Response;
    middleware.use({ method: 'POST', originalUrl: '/api/v1/projects', url: '/projects' } as Request, res403, vi.fn());
    res403.emit('finish');
    expect(warnSpy).toHaveBeenCalledOnce();

    const res500 = Object.assign(new EventEmitter(), { statusCode: 500 }) as unknown as Response;
    middleware.use({ method: 'GET', originalUrl: '/api/v1/health', url: '/health' } as Request, res500, vi.fn());
    res500.emit('finish');
    expect(errorSpy).toHaveBeenCalledOnce();
  });
});
