import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { JobsController } from './jobs.controller.js';
import { JobsService, TASK_EXPORT_QUEUE } from './jobs.service.js';

/**
 * JobsModule phía API chỉ làm nhiệm vụ Producer (đẩy job & xem trạng thái).
 * TaskExportProcessor được đăng ký riêng trong WorkerModule (tiến trình worker.ts)
 * để việc xuất hàng trăm nghìn dòng CSV không làm chậm API chính.
 */
@Module({
  imports: [BullModule.registerQueue({ name: TASK_EXPORT_QUEUE })],
  controllers: [JobsController],
  providers: [JobsService],
})
export class JobsModule {}
