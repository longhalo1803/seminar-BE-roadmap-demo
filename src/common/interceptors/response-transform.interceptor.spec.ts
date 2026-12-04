import type { CallHandler, ExecutionContext } from '@nestjs/common';
import { lastValueFrom, of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { ResponseTransformInterceptor } from './response-transform.interceptor.js';

function createContext(hasCacheControl: boolean) {
  const headers = new Map<string, string>();
  const response = {
    statusCode: 200,
    setHeader: vi.fn((key: string, value: string) => {
      headers.set(key.toLowerCase(), value);
    }),
    hasHeader: vi.fn(
      (key: string) =>
        (key.toLowerCase() === 'cache-control' && hasCacheControl) ||
        headers.has(key.toLowerCase()),
    ),
    getHeader: vi.fn((key: string) => headers.get(key.toLowerCase())),
  };
  const request = { method: 'GET', originalUrl: '/api/v1/projects/1/stats' };

  const context = {
    switchToHttp: () => ({
      getRequest: () => request,
      getResponse: () => response,
    }),
  } as unknown as ExecutionContext;

  return { context, response };
}

describe('ResponseTransformInterceptor', () => {
  it('sets Cache-Control: no-store when missing so edge proxies do not enable 304 caching', async () => {
    const interceptor = new ResponseTransformInterceptor();
    const { context, response } = createContext(false);
    const next: CallHandler = { handle: () => of({ total: 10 }) };

    const result = await lastValueFrom(interceptor.intercept(context, next));

    expect(result).toEqual({ success: true, data: { total: 10 } });
    expect(response.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
  });

  it('preserves an existing Cache-Control header', async () => {
    const interceptor = new ResponseTransformInterceptor();
    const { context, response } = createContext(true);
    const next: CallHandler = { handle: () => of({ ok: true }) };

    await lastValueFrom(interceptor.intercept(context, next));

    expect(response.setHeader).not.toHaveBeenCalledWith(
      'Cache-Control',
      'no-store',
    );
  });
});
