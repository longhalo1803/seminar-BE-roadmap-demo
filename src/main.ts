import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { cleanupOpenApiDoc } from 'nestjs-zod';
import { join } from 'node:path';
import { AppModule } from './app.module.js';

async function bootstrap(): Promise<void> {
  const logger = new Logger('Bootstrap');
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  // Tắt ETag mặc định của Express để tránh trả 304 Not Modified trên Vercel (làm mất X-Cache / X-Response-Time)
  app.disable('etag');

  // Phục vụ trực tiếp giao diện Demo (/demo.html) và Slide thuyết trình (/slides.html)
  // cùng cổng 3000 -> không lo lỗi CORS và chạy gọn trong 1 container Docker
  app.useStaticAssets(join(process.cwd(), 'public'));

  // Chuẩn hóa tiền tố đường dẫn toàn hệ thống: /api/v1/...
  app.setGlobalPrefix('api/v1');
  app.enableShutdownHooks();

  // Cấu hình tài liệu Swagger tương thích với nestjs-zod v5 (cleanupOpenApiDoc)
  const swaggerConfig = new DocumentBuilder()
    .setTitle('TaskFlow API — Backend Seminar Demo')
    .setDescription(
      'REST API Quản lý Công việc: JWT + Refresh Token Rotation, RBAC, Zod Validation, Keyset Pagination, Transaction, Redis Cache-Aside và BullMQ Worker.',
    )
    .setVersion('1.0')
    .addBearerAuth()
    .build();

  const rawDocument = SwaggerModule.createDocument(app, swaggerConfig);
  SwaggerModule.setup('docs', app, cleanupOpenApiDoc(rawDocument));

  const configService = app.get(ConfigService);
  const corsOrigin = configService.get<string>('app.corsOrigin');
  if (corsOrigin) {
    app.enableCors({
      origin:
        corsOrigin === '*'
          ? true
          : corsOrigin.split(',').map((origin) => origin.trim()),
      credentials: true,
    });
  }

  const port = configService.get<number>('app.port') ?? 3000;
  const nodeEnv = configService.get<string>('app.nodeEnv') ?? 'development';

  await app.listen(port);
  if (nodeEnv === 'production') {
    logger.log(
      `TaskFlow API listening on port ${port} (API: /api/v1, Swagger: /docs)`,
    );
  } else {
    logger.log(`TaskFlow API listening on http://localhost:${port}/api/v1`);
    logger.log(`Slides:  http://localhost:${port}/slides.html`);
    logger.log(`Demo UI: http://localhost:${port}/demo.html`);
    logger.log(`Swagger: http://localhost:${port}/docs`);
  }
}

await bootstrap();
