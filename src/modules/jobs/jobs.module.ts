import { BullModule } from '@nestjs/bullmq';
import { Module, type Provider } from '@nestjs/common';
import { JobsController } from './jobs.controller.js';
import { JobsService, TASK_EXPORT_QUEUE } from './jobs.service.js';
import { TaskExportProcessor } from './processors/task-export.processor.js';

const embeddedWorkerProviders: Provider[] =
  process.env.ENABLE_EMBEDDED_WORKER === 'true' ? [TaskExportProcessor] : [];

/**
 * JobsModule phía API mặc định chỉ làm Producer (đẩy job & xem trạng thái).
 * Khi bật ENABLE_EMBEDDED_WORKER=true (chế độ demo gộp 1 container trên Vercel),
 * TaskExportProcessor được đăng ký chung để xử lý BullMQ trong tiến trình API.
 */
@Module({
  imports: [BullModule.registerQueue({ name: TASK_EXPORT_QUEUE })],
  controllers: [JobsController],
  providers: [JobsService, ...embeddedWorkerProviders],
})
export class JobsModule {}
