import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Job } from 'bullmq';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../../../database/prisma.service.js';
import type { TaskExportJobData } from '../jobs.service.js';
import {
  cleanupExpiredExports,
  TaskExportProcessor,
} from './task-export.processor.js';

describe('cleanupExpiredExports', () => {
  const tempDirs: string[] = [];

  async function createTempDir(): Promise<string> {
    const dir = await fs.promises.mkdtemp(
      path.join(os.tmpdir(), 'task-export-test-'),
    );
    tempDirs.push(dir);
    return dir;
  }

  afterEach(async () => {
    vi.restoreAllMocks();
    await Promise.all(
      tempDirs
        .splice(0)
        .map((dir) => fs.promises.rm(dir, { recursive: true, force: true })),
    );
  });

  it('deletes only expired csv export and temp csv files while keeping fresh files, non-csv files, .gitkeep, and subdirectories', async () => {
    const dir = await createTempDir();
    const now = new Date('2026-12-03T12:00:00.000Z').getTime();
    const twoHoursAgo = new Date(now - 2 * 60 * 60 * 1000);
    const oneHourAgo = new Date(now - 60 * 60 * 1000);
    const fiveMinutesAgo = new Date(now - 5 * 60 * 1000);

    const filesWithMtimes: Array<[string, Date]> = [
      ['.gitkeep', twoHoursAgo],
      ['tasks-old.csv', twoHoursAgo],
      ['.tmp-stale.csv', twoHoursAgo],
      ['tasks-boundary.csv', oneHourAgo],
      ['tasks-fresh.csv', fiveMinutesAgo],
      ['.tmp-active.csv', fiveMinutesAgo],
      ['notes.txt', twoHoursAgo],
    ];

    for (const [name, mtime] of filesWithMtimes) {
      const filePath = path.join(dir, name);
      await fs.promises.writeFile(filePath, 'content', 'utf8');
      await fs.promises.utimes(filePath, mtime, mtime);
    }

    const subdirPath = path.join(dir, 'tasks-subdir.csv');
    await fs.promises.mkdir(subdirPath);
    await fs.promises.utimes(subdirPath, twoHoursAgo, twoHoursAgo);

    const deletedCount = await cleanupExpiredExports(dir, 60 * 60 * 1000, now);

    expect(deletedCount).toBe(2);

    const remaining = await fs.promises.readdir(dir);
    expect(remaining.sort()).toEqual(
      [
        '.gitkeep',
        '.tmp-active.csv',
        'notes.txt',
        'tasks-boundary.csv',
        'tasks-fresh.csv',
        'tasks-subdir.csv',
      ].sort(),
    );
  });

  it('resolves to 0 without throwing when export directory does not exist', async () => {
    const dir = await createTempDir();
    const missingDir = path.join(dir, 'missing');
    const warnSpy = vi
      .spyOn(Logger, 'warn')
      .mockImplementation(() => undefined);

    await expect(cleanupExpiredExports(missingDir)).resolves.toBe(0);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('logs Logger.warn and never throws on unexpected FS errors', async () => {
    const dir = await createTempDir();
    const fileInsteadOfDir = path.join(dir, 'not-a-dir');
    await fs.promises.writeFile(fileInsteadOfDir, 'x', 'utf8');
    const warnSpy = vi
      .spyOn(Logger, 'warn')
      .mockImplementation(() => undefined);

    await expect(cleanupExpiredExports(fileInsteadOfDir)).resolves.toBe(0);
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  it('runs retention cleanup after TaskExportProcessor finishes renaming the exported CSV', async () => {
    const dir = await createTempDir();
    const expiredFile = path.join(dir, 'tasks-expired.csv');
    await fs.promises.writeFile(expiredFile, 'old', 'utf8');
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
    await fs.promises.utimes(expiredFile, twoHoursAgo, twoHoursAgo);

    const prisma = {
      task: {
        count: vi.fn().mockResolvedValue(0),
        findMany: vi.fn().mockResolvedValue([]),
      },
    } as unknown as PrismaService;
    const configService = {
      get: vi.fn().mockReturnValue(dir),
    } as unknown as ConfigService;
    const job = {
      id: 'export-p1-ALL-test',
      attemptsMade: 0,
      data: { projectId: 1, requestedBy: 1 },
      updateProgress: vi.fn().mockResolvedValue(undefined),
    } as unknown as Job<TaskExportJobData>;

    const processor = new TaskExportProcessor(prisma, configService);
    const result = await processor.process(job);

    expect(result).toEqual({
      fileName: 'tasks-export-p1-ALL-test.csv',
      rowCount: 0,
    });

    const files = await fs.promises.readdir(dir);
    expect(files).toEqual(['tasks-export-p1-ALL-test.csv']);
  });
});
