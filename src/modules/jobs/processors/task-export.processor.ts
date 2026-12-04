import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Job } from 'bullmq';
import { format } from 'fast-csv';
import { once } from 'node:events';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { PrismaService } from '../../../database/prisma.service.js';
import {
  TASK_EXPORT_QUEUE,
  type TaskExportJobData,
  type TaskExportJobResult,
} from '../jobs.service.js';

const EXPORT_BATCH_SIZE = 2000;
const CSV_FORMULA_PREFIX = /^[=+\-@\t\r]/;
const EXPORT_CSV_PATTERN = /^(?:\.tmp-)?tasks-.*\.csv$/;
const EXPORT_TEMP_PATTERN = /^\.tmp-.*\.csv$/;

/**
 * Dọn các file CSV xuất cũ (và file tạm .tmp-*.csv bị bỏ dở) quá hạn retention.
 * Bỏ qua thư mục không tồn tại, .gitkeep và thư mục con; chỉ log warn khi gặp lỗi FS, không ném lỗi.
 */
export async function cleanupExpiredExports(
  exportDir: string,
  maxAgeMs = 60 * 60 * 1000,
  nowMs = Date.now(),
): Promise<number> {
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(exportDir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return 0;
    }
    Logger.warn(
      `Không thể đọc thư mục export "${exportDir}": ${error instanceof Error ? error.message : String(error)}`,
      'TaskExportProcessor',
    );
    return 0;
  }

  const cutoffMs = nowMs - maxAgeMs;
  let deletedCount = 0;

  for (const entry of entries) {
    if (entry.name === '.gitkeep' || !entry.isFile()) {
      continue;
    }

    if (
      !EXPORT_CSV_PATTERN.test(entry.name) &&
      !EXPORT_TEMP_PATTERN.test(entry.name)
    ) {
      continue;
    }

    const filePath = path.join(exportDir, entry.name);
    try {
      const stats = await fs.promises.stat(filePath);
      if (!stats.isFile() || stats.mtimeMs >= cutoffMs) {
        continue;
      }

      await fs.promises.unlink(filePath);
      deletedCount += 1;
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
        continue;
      }
      Logger.warn(
        `Không thể xóa file export cũ "${filePath}": ${error instanceof Error ? error.message : String(error)}`,
        'TaskExportProcessor',
      );
    }
  }

  return deletedCount;
}

/**
 * Chống CSV Formula Injection khi mở file bằng Excel/Google Sheets:
 * nếu giá trị bắt đầu bằng =, +, -, @, tab hoặc CR thì thêm dấu nháy đơn phía trước.
 */
export function sanitizeCsvCell(value: string): string {
  return CSV_FORMULA_PREFIX.test(value) ? `'${value}` : value;
}

/**
 * Worker Consumer chạy ở tiến trình riêng (src/worker.ts):
 * - Đọc PostgreSQL theo từng lô Keyset (id > lastId, mỗi lần 2.000 dòng) để RAM luôn nhẹ.
 * - Ghi luồng (stream) vào file tạm `.tmp-<jobId>.csv` rồi đổi tên nguyên tử sang `tasks-<jobId>.csv`
 *   -> đảm bảo tính Idempotent: dù job bị retry nhiều lần cũng không bao giờ tạo file trùng hay file hỏng.
 */
@Processor(TASK_EXPORT_QUEUE)
export class TaskExportProcessor extends WorkerHost {
  private readonly logger = new Logger(TaskExportProcessor.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
  ) {
    super();
  }

  async process(
    job: Job<TaskExportJobData>,
  ): Promise<TaskExportJobResult> {
    const { projectId, status, simulateTransientError } = job.data;

    this.logger.log(
      `Bắt đầu xử lý job=${job.id} (attempt ${job.attemptsMade + 1}) cho projectId=${projectId}`,
    );

    // Kịch bản Demo Retry: lần thử đầu (attemptsMade === 0) cố ý ném lỗi tạm thời,
    // BullMQ sẽ tự đợi 2 giây rồi chạy lại lần 2 thành công.
    if (simulateTransientError && job.attemptsMade === 0) {
      this.logger.warn(`Job=${job.id}: Giả lập lỗi tạm thời ở lần chạy đầu tiên`);
      throw new Error('Simulated transient failure on first attempt');
    }

    const exportDir =
      this.configService.get<string>('app.exportDir') ?? './exports';
    await fs.promises.mkdir(exportDir, { recursive: true });

    const safeJobId = String(job.id).replace(/[^a-zA-Z0-9_-]/g, '_');
    const finalFileName = `tasks-${safeJobId}.csv`;
    const tempPath = path.join(exportDir, `.tmp-${safeJobId}.csv`);
    const finalPath = path.join(exportDir, finalFileName);

    const baseWhere = {
      projectId,
      ...(status ? { status } : {}),
    };

    const totalRows = await this.prisma.task.count({ where: baseWhere });

    const writeStream = fs.createWriteStream(tempPath, { encoding: 'utf8' });
    const csvStream = format({
      headers: [
        'id',
        'projectId',
        'assigneeId',
        'title',
        'priority',
        'status',
        'deadline',
        'createdAt',
      ],
    });
    csvStream.pipe(writeStream);

    let lastId = 0;
    let exportedCount = 0;

    try {
      while (true) {
        const batch = await this.prisma.task.findMany({
          where: {
            ...baseWhere,
            id: { gt: lastId },
          },
          orderBy: { id: 'asc' },
          take: EXPORT_BATCH_SIZE,
          select: {
            id: true,
            projectId: true,
            assigneeId: true,
            title: true,
            priority: true,
            status: true,
            deadline: true,
            createdAt: true,
          },
        });

        if (batch.length === 0) break;

        for (const task of batch) {
          const canContinue = csvStream.write({
            id: task.id,
            projectId: task.projectId,
            assigneeId: task.assigneeId ?? '',
            title: sanitizeCsvCell(task.title),
            priority: task.priority,
            status: task.status,
            deadline: task.deadline ? task.deadline.toISOString() : '',
            createdAt: task.createdAt.toISOString(),
          });

          if (!canContinue) {
            await once(csvStream, 'drain');
          }
        }

        lastId = batch[batch.length - 1].id;
        exportedCount += batch.length;

        const progress =
          totalRows > 0
            ? Math.min(99, Math.round((exportedCount / totalRows) * 100))
            : 100;
        await job.updateProgress(progress);
      }

      csvStream.end();
      await once(writeStream, 'finish');

      // Đổi tên nguyên tử từ file tạm sang file chính thức -> chống trùng lặp và file ghi dở
      await fs.promises.rename(tempPath, finalPath);
      await cleanupExpiredExports(exportDir);
      await job.updateProgress(100);

      this.logger.log(
        `Hoàn tất job=${job.id}: đã xuất ${exportedCount} dòng ra ${finalFileName}`,
      );

      return {
        fileName: finalFileName,
        rowCount: exportedCount,
      };
    } catch (error) {
      writeStream.destroy();
      await fs.promises.rm(tempPath, { force: true }).catch(() => undefined);
      throw error;
    }
  }
}
