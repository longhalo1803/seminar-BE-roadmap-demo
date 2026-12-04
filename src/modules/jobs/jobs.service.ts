import { InjectQueue } from '@nestjs/bullmq';
import { HttpStatus, Injectable } from '@nestjs/common';
import { Role, TaskStatus } from '@prisma/client';
import type { Queue } from 'bullmq';
import { randomUUID } from 'node:crypto';
import { ErrorCode } from '../../common/constants/error-codes.enum.js';
import type { AuthenticatedUser } from '../../common/decorators/current-user.decorator.js';
import { AppException } from '../../common/exceptions/app.exception.js';
import { PrismaService } from '../../database/prisma.service.js';
import type { ExportTasksDto } from './dto/export-tasks.dto.js';

export const TASK_EXPORT_QUEUE = 'task-export';
export const EXPORT_PROJECT_CSV_JOB = 'export-project-csv';

export interface TaskExportJobData {
  projectId: number;
  status?: TaskStatus;
  requestedBy: number;
  simulateTransientError?: boolean;
}

export interface TaskExportJobResult {
  fileName: string;
  rowCount: number;
}

/**
 * Phía Producer (chạy trong tiến trình API):
 * Chỉ nhận yêu cầu, đẩy 1 gói tin nhỏ (projectId + bộ lọc) vào Redis BullMQ
 * rồi trả về ngay 202 Accepted để không bắt client chờ xuất hàng trăm nghìn dòng.
 */
@Injectable()
export class JobsService {
  constructor(
    @InjectQueue(TASK_EXPORT_QUEUE)
    private readonly exportQueue: Queue<TaskExportJobData, TaskExportJobResult>,
    private readonly prisma: PrismaService,
  ) {}

  async enqueueTaskExport(user: AuthenticatedUser, dto: ExportTasksDto) {
    if (user.role === Role.MEMBER) {
      throw new AppException(
        ErrorCode.AUTH_FORBIDDEN,
        'Bạn không có quyền xuất file CSV công việc',
        HttpStatus.FORBIDDEN,
      );
    }

    const project = await this.prisma.project.findUnique({
      where: { id: dto.projectId },
      select: { id: true },
    });

    if (!project) {
      throw new AppException(
        ErrorCode.RESOURCE_NOT_FOUND,
        `Không tìm thấy dự án #${dto.projectId}`,
        HttpStatus.NOT_FOUND,
      );
    }

    const jobId = `export-p${dto.projectId}-${dto.status ?? 'ALL'}-${Date.now()}-${randomUUID().slice(0, 6)}`;

    const job = await this.exportQueue.add(
      EXPORT_PROJECT_CSV_JOB,
      {
        projectId: dto.projectId,
        status: dto.status,
        requestedBy: user.sub,
        simulateTransientError: dto.simulateTransientError,
      },
      {
        jobId,
        // Tự động thử lại tối đa 3 lần, giãn cách tăng dần theo cấp số nhân (2s -> 4s -> 8s)
        attempts: 3,
        backoff: {
          type: 'exponential',
          delay: 2000,
        },
        removeOnComplete: { age: 3600 },
        removeOnFail: { age: 86400 },
      },
    );

    return {
      jobId: String(job.id),
      status: 'queued',
      statusUrl: `/api/v1/jobs/${job.id}`,
    };
  }

  async getJobStatus(jobId: string, user: AuthenticatedUser) {
    const job = await this.exportQueue.getJob(jobId);

    if (!job) {
      throw new AppException(
        ErrorCode.RESOURCE_NOT_FOUND,
        `Không tìm thấy job #${jobId}`,
        HttpStatus.NOT_FOUND,
      );
    }

    if (user.role !== Role.ADMIN && job.data.requestedBy !== user.sub) {
      throw new AppException(
        ErrorCode.AUTH_FORBIDDEN,
        'Bạn không có quyền xem tiến độ job này',
        HttpStatus.FORBIDDEN,
      );
    }

    const state = await job.getState();
    const rawResult = job.returnvalue;
    const result: TaskExportJobResult | null = rawResult
      ? {
          fileName: rawResult.fileName,
          rowCount: rawResult.rowCount,
        }
      : null;

    return {
      jobId: String(job.id),
      state,
      progress: job.progress,
      attemptsMade: job.attemptsMade,
      result,
      failedReason: job.failedReason ?? null,
    };
  }
}
