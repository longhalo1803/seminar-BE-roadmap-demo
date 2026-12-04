import { TaskPriority, TaskStatus } from '@prisma/client';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

export const CreateTaskSchema = z.strictObject({
  projectId: z.number().int().positive(),
  assigneeId: z.number().int().positive().optional(),
  title: z
    .string()
    .trim()
    .min(1, 'Tiêu đề công việc không được để trống')
    .max(255),
  description: z.string().trim().max(2000).optional(),
  priority: z.nativeEnum(TaskPriority).optional().default(TaskPriority.MEDIUM),
  deadline: z.string().datetime().optional(),
});

export class CreateTaskDto extends createZodDto(CreateTaskSchema) {}

export const QueryTasksSchema = z.object({
  projectId: z.coerce.number().int().positive().optional(),
  assigneeId: z.coerce.number().int().positive().optional(),
  status: z.nativeEnum(TaskStatus).optional(),
  priority: z.nativeEnum(TaskPriority).optional(),
  cursor: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional().default(20),
  // Mặc định dùng Keyset/Cursor nhanh ở trang sâu; giữ mode=offset để đối chứng hiệu năng khi Demo
  mode: z.enum(['cursor', 'offset']).optional().default('cursor'),
  page: z.coerce.number().int().min(1).optional().default(1),
  // Tùy chọn sắp xếp cho Demo bẫy lặp dòng khi ORDER BY cột không duy nhất (priority) thiếu id DESC
  sortBy: z.enum(['createdAt', 'priority']).optional().default('createdAt'),
  unstableSort: z.enum(['true', 'false']).optional().default('false'),
});

export class QueryTasksDto extends createZodDto(QueryTasksSchema) {}

export const UpdateTaskStatusSchema = z.strictObject({
  status: z.nativeEnum(TaskStatus),
  // Cờ tùy chọn cho buổi Demo Seminar: bật true để giả lập lỗi giữa chừng chứng minh Transaction tự Rollback
  simulateError: z.boolean().optional().default(false),
});

export class UpdateTaskStatusDto extends createZodDto(UpdateTaskStatusSchema) {}

export const DemoExplainQuerySchema = z.object({
  mode: z.enum(['func_wrap', 'range_opt']).optional().default('func_wrap'),
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Ngày phải có định dạng YYYY-MM-DD')
    .optional()
    .default('2026-06-15'),
});

export class DemoExplainQueryDto extends createZodDto(DemoExplainQuerySchema) {}
