import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

export const CreateProjectSchema = z.strictObject({
  name: z
    .string()
    .trim()
    .min(1, 'Tên dự án không được để trống')
    .max(150, 'Tên dự án tối đa 150 ký tự'),
  description: z.string().trim().max(1000).optional(),
});

export class CreateProjectDto extends createZodDto(CreateProjectSchema) {}

export const QueryProjectsSchema = z.object({
  // Cờ tùy chọn cho buổi Demo Seminar: truyền ?demoNPlus1=true để bật phiên bản lỗi N+1 so sánh tốc độ
  demoNPlus1: z.enum(['true', 'false']).optional().default('false'),
});

export class QueryProjectsDto extends createZodDto(QueryProjectsSchema) {}

export const DemoIncrementSchema = z.strictObject({
  mode: z.enum(['unsafe', 'atomic', 'for_update']).optional().default('unsafe'),
  delayMs: z.number().int().min(0).max(500).optional().default(150),
});

export class DemoIncrementDto extends createZodDto(DemoIncrementSchema) {}

export const DemoPoolHoldSchema = z.strictObject({
  mode: z.enum(['inside_tx', 'outside_tx']).optional().default('inside_tx'),
  delayMs: z.number().int().min(100).max(3000).optional().default(1200),
});

export class DemoPoolHoldDto extends createZodDto(DemoPoolHoldSchema) {}
