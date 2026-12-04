import { describe, expect, it } from 'vitest';
import {
  getQueryCount,
  incrementQueryCount,
  runWithRequestContext,
} from './request-context.js';

describe('request-context', () => {
  it('returns 0 outside an active request context', () => {
    incrementQueryCount();
    expect(getQueryCount()).toBe(0);
  });

  it('tracks query counts independently across concurrent request contexts', async () => {
    const [countA, countB] = await Promise.all([
      runWithRequestContext(async () => {
        incrementQueryCount();
        await new Promise((resolve) => setTimeout(resolve, 10));
        incrementQueryCount();
        return getQueryCount();
      }),
      runWithRequestContext(async () => {
        incrementQueryCount();
        return getQueryCount();
      }),
    ]);

    expect(countA).toBe(2);
    expect(countB).toBe(1);
    expect(getQueryCount()).toBe(0);
  });
});
