import { HttpStatus } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { describe, expect, it, vi } from 'vitest';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { AppException } from './common/exceptions/app.exception.js';
import { PrismaService } from './database/prisma.service.js';
import { RedisService } from './redis/redis.service.js';

describe('AppController & AppService', () => {
  it('returns ok status when PostgreSQL and Redis are reachable', async () => {
    const app: TestingModule = await Test.createTestingModule({
      controllers: [AppController],
      providers: [
        AppService,
        {
          provide: PrismaService,
          useValue: { $queryRaw: vi.fn().mockResolvedValue([{ '?column?': 1 }]) },
        },
        {
          provide: RedisService,
          useValue: { ping: vi.fn().mockResolvedValue('PONG') },
        },
      ],
    }).compile();

    const controller = app.get(AppController);
    await expect(controller.healthCheck()).resolves.toEqual({
      status: 'ok',
      postgres: 'up',
      redis: 'up',
    });
  });

  it('throws 503 Service Unavailable when Redis does not reply PONG', async () => {
    const app: TestingModule = await Test.createTestingModule({
      controllers: [AppController],
      providers: [
        AppService,
        {
          provide: PrismaService,
          useValue: { $queryRaw: vi.fn().mockResolvedValue([{ '?column?': 1 }]) },
        },
        {
          provide: RedisService,
          useValue: { ping: vi.fn().mockResolvedValue('FAIL') },
        },
      ],
    }).compile();

    const controller = app.get(AppController);
    await expect(controller.healthCheck()).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof AppException &&
        err.getStatus() === HttpStatus.SERVICE_UNAVAILABLE,
    );
  });
});
