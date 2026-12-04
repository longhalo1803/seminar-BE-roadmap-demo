import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import configuration, {
  buildRedisConnectionOptions,
} from './config/configuration.js';
import { validateEnv } from './config/env.validation.js';
import { PrismaModule } from './database/prisma.module.js';
import { TASK_EXPORT_QUEUE } from './modules/jobs/jobs.service.js';
import { TaskExportProcessor } from './modules/jobs/processors/task-export.processor.js';

/**
 * Root module riêng cho tiến trình Worker (chạy bằng `node dist/worker`).
 * Không mở cổng HTTP, chỉ kết nối PostgreSQL + Redis BullMQ để xử lý hàng đợi nền.
 */
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validate: validateEnv,
      load: [configuration],
    }),
    PrismaModule,
    BullModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => ({
        connection: {
          ...buildRedisConnectionOptions(configService),
          maxRetriesPerRequest: null,
        },
      }),
    }),
    BullModule.registerQueue({ name: TASK_EXPORT_QUEUE }),
  ],
  providers: [TaskExportProcessor],
})
export class WorkerModule {}
