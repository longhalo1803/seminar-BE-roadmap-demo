import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { AppModule } from './../src/app.module.js';

describe('AppController (e2e)', () => {
  let app: INestApplication<App>;

  beforeEach(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix('api/v1');
    await app.init();
  });

  it('/api/v1/health (GET)', () => {
    return request(app.getHttpServer())
      .get('/api/v1/health')
      .expect(200)
      .expect((res) => {
        expect(res.body).toEqual({
          success: true,
          data: {
            status: 'ok',
            postgres: 'up',
            redis: 'up',
          },
        });
      });
  });

  it('/api/v1/projects (GET) rejects unauthenticated requests with 401 AUTH_TOKEN_INVALID', () => {
    return request(app.getHttpServer())
      .get('/api/v1/projects')
      .expect(401)
      .expect((res) => {
        expect(res.body.success).toBe(false);
        expect(res.body.errorCode).toBe('AUTH_TOKEN_INVALID');
      });
  });

  afterEach(async () => {
    await app.close();
  });
});
