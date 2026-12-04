import { HttpStatus } from '@nestjs/common';
import { Role } from '@prisma/client';
import type { Queue } from 'bullmq';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '../../common/constants/error-codes.enum.js';
import { AppException } from '../../common/exceptions/app.exception.js';
import type { PrismaService } from '../../database/prisma.service.js';
import {
  JobsService,
  type TaskExportJobData,
  type TaskExportJobResult,
} from './jobs.service.js';
import { sanitizeCsvCell } from './processors/task-export.processor.js';

describe('JobsService security controls', () => {
  const memberUser = { sub: 3, email: 'member@taskflow.local', role: Role.MEMBER };
  const managerUser = { sub: 2, email: 'manager@taskflow.local', role: Role.MANAGER };
  const otherManager = { sub: 9, email: 'manager2@taskflow.local', role: Role.MANAGER };
  const adminUser = { sub: 1, email: 'admin@taskflow.local', role: Role.ADMIN };

  it('forbids MEMBER from enqueueing project CSV export', async () => {
    const queue = { add: vi.fn(), getJob: vi.fn() } as unknown as Queue<
      TaskExportJobData,
      TaskExportJobResult
    >;
    const prisma = { project: { findUnique: vi.fn() } } as unknown as PrismaService;
    const service = new JobsService(queue, prisma);

    await expect(
      service.enqueueTaskExport(memberUser, { projectId: 1, simulateTransientError: false }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof AppException &&
        err.errorCode === ErrorCode.AUTH_FORBIDDEN &&
        err.getStatus() === HttpStatus.FORBIDDEN,
    );
  });

  it('forbids non-owner non-ADMIN from inspecting another user job status', async () => {
    const mockJob = {
      id: 'export-p1-ALL-123',
      data: { projectId: 1, requestedBy: managerUser.sub },
      progress: 100,
      attemptsMade: 1,
      returnvalue: { fileName: 'tasks-export-p1-ALL-123.csv', rowCount: 10 },
      failedReason: null,
      getState: vi.fn().mockResolvedValue('completed'),
    };
    const queue = {
      getJob: vi.fn().mockResolvedValue(mockJob),
    } as unknown as Queue<TaskExportJobData, TaskExportJobResult>;
    const prisma = {} as PrismaService;
    const service = new JobsService(queue, prisma);

    await expect(service.getJobStatus('export-p1-ALL-123', otherManager)).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof AppException &&
        err.errorCode === ErrorCode.AUTH_FORBIDDEN &&
        err.getStatus() === HttpStatus.FORBIDDEN,
    );

    const ownerView = await service.getJobStatus('export-p1-ALL-123', managerUser);
    expect(ownerView.result).toEqual({
      fileName: 'tasks-export-p1-ALL-123.csv',
      rowCount: 10,
    });

    const adminView = await service.getJobStatus('export-p1-ALL-123', adminUser);
    expect(adminView.state).toBe('completed');
  });

  it('neutralizes CSV formula prefixes in sanitizeCsvCell', () => {
    expect(sanitizeCsvCell('=cmd|"/c calc"!A0')).toBe("'=cmd|\"/c calc\"!A0");
    expect(sanitizeCsvCell('+SUM(A1:A2)')).toBe("'+SUM(A1:A2)");
    expect(sanitizeCsvCell('-1+1')).toBe("'-1+1");
    expect(sanitizeCsvCell('@HYPERLINK("x")')).toBe("'@HYPERLINK(\"x\")");
    expect(sanitizeCsvCell('Task #1 - Normal')).toBe('Task #1 - Normal');
  });
});

describe('JobsService jobId uniqueness', () => {
  const managerUser = {
    sub: 2,
    email: 'manager@taskflow.local',
    role: Role.MANAGER,
  };

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('generates distinct jobIds when two exports are enqueued in the same millisecond', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-03T00:00:00Z'));

    const queue = {
      add: vi
        .fn()
        .mockImplementation((_name, _data, opts?: { jobId?: string }) =>
          Promise.resolve({ id: opts?.jobId }),
        ),
      getJob: vi.fn(),
    } as unknown as Queue<TaskExportJobData, TaskExportJobResult>;
    const prisma = {
      project: { findUnique: vi.fn().mockResolvedValue({ id: 1 }) },
    } as unknown as PrismaService;
    const service = new JobsService(queue, prisma);

    const res1 = await service.enqueueTaskExport(managerUser, {
      projectId: 1,
      simulateTransientError: false,
    });
    const res2 = await service.enqueueTaskExport(managerUser, {
      projectId: 1,
      simulateTransientError: false,
    });

    expect(res1.jobId).not.toBe(res2.jobId);
  });
});
