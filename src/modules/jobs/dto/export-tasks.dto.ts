import { TaskStatus } from '@prisma/client';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

export const ExportTasksSchema = z.strictObject({
  projectId: z.number().int().positive(),
  status: z.nativeEnum(TaskStatus).optional(),
  // Cờ dùng cho buổi Demo Seminar: bật true để lần thử đầu giả lập lỗi mạng, lần retry 2 tự thành công
  simulateTransientError: z.boolean().optional().default(false),
});

export class ExportTasksDto extends createZodDto(ExportTasksSchema) {}
