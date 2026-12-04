import { AsyncLocalStorage } from 'node:async_hooks';

interface RequestContextStore {
  queryCount: number;
}

const requestContextStorage = new AsyncLocalStorage<RequestContextStore>();

/**
 * Chạy luồng xử lý của 1 HTTP request trong AsyncLocalStorage riêng
 * để đếm chính xác số câu SQL của chính request đó ngay cả khi nhiều request chạy song song.
 */
export function runWithRequestContext<T>(fn: () => T): T {
  return requestContextStorage.run({ queryCount: 0 }, fn);
}

/**
 * Tăng bộ đếm truy vấn Prisma của request hiện tại lên 1.
 */
export function incrementQueryCount(): void {
  const store = requestContextStorage.getStore();
  if (store) {
    store.queryCount += 1;
  }
}

/**
 * Lấy tổng số câu truy vấn Prisma đã chạy trong request hiện tại.
 */
export function getQueryCount(): number {
  return requestContextStorage.getStore()?.queryCount ?? 0;
}
