import { HttpStatus } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '../../common/constants/error-codes.enum.js';
import { AppException } from '../../common/exceptions/app.exception.js';
import type { PrismaService } from '../../database/prisma.service.js';
import type { RedisService } from '../../redis/redis.service.js';
import { ProjectsService } from './projects.service.js';

describe('ProjectsService demoIncrementTaskCount', () => {
  const redis = {
    getJson: vi.fn(),
    setJson: vi.fn(),
    del: vi.fn(),
  } as unknown as RedisService;

  it('overwrites readBefore + 1 in unsafe mode (Lost Update trap)', async () => {
    const tx = {
      project: {
        findUnique: vi.fn().mockResolvedValue({ id: 1, taskCount: 100 }),
        update: vi.fn().mockResolvedValue({ id: 1, taskCount: 101 }),
      },
    };
    const prisma = {
      $transaction: vi.fn((cb: (client: typeof tx) => Promise<unknown>) =>
        cb(tx),
      ),
    } as unknown as PrismaService;

    const service = new ProjectsService(prisma, redis);
    const result = await service.demoIncrementTaskCount(1, {
      mode: 'unsafe',
      delayMs: 0,
    });

    expect(tx.project.update).toHaveBeenCalledWith({
      where: { id: 1 },
      data: { taskCount: 101 },
      select: { id: true, taskCount: true },
    });
    expect(result).toEqual({
      projectId: 1,
      mode: 'unsafe',
      readBefore: 100,
      taskCountAfter: 101,
    });
  });

  it('uses atomic DB increment in atomic mode', async () => {
    const tx = {
      project: {
        findUnique: vi.fn().mockResolvedValue({ id: 1, taskCount: 100 }),
        update: vi.fn().mockResolvedValue({ id: 1, taskCount: 102 }),
      },
    };
    const prisma = {
      $transaction: vi.fn((cb: (client: typeof tx) => Promise<unknown>) =>
        cb(tx),
      ),
    } as unknown as PrismaService;

    const service = new ProjectsService(prisma, redis);
    const result = await service.demoIncrementTaskCount(1, {
      mode: 'atomic',
      delayMs: 0,
    });

    expect(tx.project.update).toHaveBeenCalledWith({
      where: { id: 1 },
      data: { taskCount: { increment: 1 } },
      select: { id: true, taskCount: true },
    });
    expect(result.taskCountAfter).toBe(102);
  });

  it('locks row with SELECT ... FOR UPDATE in for_update mode', async () => {
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([{ id: 1, task_count: 100 }]),
      project: {
        update: vi.fn().mockResolvedValue({ id: 1, taskCount: 101 }),
      },
    };
    const prisma = {
      $transaction: vi.fn((cb: (client: typeof tx) => Promise<unknown>) =>
        cb(tx),
      ),
    } as unknown as PrismaService;

    const service = new ProjectsService(prisma, redis);
    const result = await service.demoIncrementTaskCount(1, {
      mode: 'for_update',
      delayMs: 0,
    });

    expect(tx.$queryRaw).toHaveBeenCalledOnce();
    expect(tx.project.update).toHaveBeenCalledWith({
      where: { id: 1 },
      data: { taskCount: 101 },
      select: { id: true, taskCount: true },
    });
    expect(result.taskCountAfter).toBe(101);
  });

  it('throws 404 when project does not exist', async () => {
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([]),
    };
    const prisma = {
      $transaction: vi.fn((cb: (client: typeof tx) => Promise<unknown>) =>
        cb(tx),
      ),
    } as unknown as PrismaService;

    const service = new ProjectsService(prisma, redis);
    await expect(
      service.demoIncrementTaskCount(999, { mode: 'for_update', delayMs: 0 }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof AppException &&
        err.errorCode === ErrorCode.RESOURCE_NOT_FOUND &&
        err.getStatus() === HttpStatus.NOT_FOUND,
    );
  });

  it('releases DB transaction quickly in outside_tx mode of demoPoolHold', async () => {
    const tx = {
      project: {
        findUnique: vi
          .fn()
          .mockResolvedValue({ id: 1, name: 'Core Platform Migration' }),
      },
    };
    const miniPool = {
      $transaction: vi.fn((cb: (client: typeof tx) => Promise<unknown>) =>
        cb(tx),
      ),
      $disconnect: vi.fn(),
    };
    const prisma = {} as unknown as PrismaService;
    const service = new ProjectsService(prisma, redis);
    (service as unknown as { demoPoolPrisma: typeof miniPool }).demoPoolPrisma =
      miniPool;

    const res = await service.demoPoolHold(1, {
      mode: 'outside_tx',
      delayMs: 25,
    });

    expect(miniPool.$transaction).toHaveBeenCalledOnce();
    expect(res.mode).toBe('outside_tx');
    expect(res.poolLimit).toBe(2);
    expect(res.totalMs).toBeGreaterThanOrEqual(20);
    expect(res.dbHoldMs).toBeLessThan(res.totalMs);
  });
});
