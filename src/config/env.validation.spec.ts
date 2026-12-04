import { afterEach, describe, expect, it } from 'vitest';
import configuration, { buildRedisConnectionOptions } from './configuration.js';
import { validateEnv } from './env.validation.js';

describe('env config', () => {
  const originalEnv = { ...process.env };
  const baseRequiredEnv = {
    NODE_ENV: 'test',
    PORT: '3000',
    DATABASE_HOST: 'localhost',
    DATABASE_PORT: '5432',
    DATABASE_USERNAME: 'taskflow',
    DATABASE_PASSWORD: 'p@ss#word',
    DATABASE_NAME: 'taskflow_db',
    DB_LOG_QUERIES: 'false',
    REDIS_HOST: 'localhost',
    REDIS_PORT: '6379',
    JWT_ACCESS_SECRET: 'a'.repeat(32),
    JWT_ACCESS_EXPIRES_IN: '15m',
    JWT_REFRESH_SECRET: 'b'.repeat(32),
    JWT_REFRESH_EXPIRES_IN: '7d',
    EXPORT_DIR: './exports',
  };

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('validates split database fields and PORT without requiring DATABASE_URL', () => {
    const parsed = validateEnv({
      ...baseRequiredEnv,
      PORT: '4000',
      APP_CORS_ORIGIN: 'http://localhost:3000',
    });

    expect(parsed.PORT).toBe(4000);
    expect(parsed.DATABASE_HOST).toBe('localhost');
  });

  it('fails fast when required env variables are omitted instead of falling back to defaults', () => {
    expect(() =>
      validateEnv({
        REDIS_HOST: 'localhost',
        JWT_ACCESS_SECRET: 'a'.repeat(32),
        JWT_REFRESH_SECRET: 'b'.repeat(32),
      }),
    ).toThrow(/DATABASE_URL|NODE_ENV|PORT/);
  });

  it('builds URL-encoded database.url from split DATABASE_* variables and reads PORT', () => {
    process.env.PORT = '4100';
    process.env.APP_CORS_ORIGIN = 'http://localhost:5173';
    process.env.DATABASE_HOST = 'postgres';
    process.env.DATABASE_PORT = '5432';
    process.env.DATABASE_USERNAME = 'taskflow';
    process.env.DATABASE_PASSWORD = 'p@ss#word';
    process.env.DATABASE_NAME = 'taskflow_db';

    const cfg = configuration();
    expect(cfg.app.port).toBe(4100);
    expect(cfg.app.corsOrigin).toBe('http://localhost:5173');
    expect(cfg.database.url).toBe(
      'postgresql://taskflow:p%40ss%23word@postgres:5432/taskflow_db?schema=public',
    );
  });

  it('treats empty REDIS_PASSWORD as undefined and omits password from buildRedisConnectionOptions', () => {
    const parsed = validateEnv({
      ...baseRequiredEnv,
      REDIS_PASSWORD: '   ',
    });
    expect(parsed.REDIS_PASSWORD).toBeUndefined();

    process.env.REDIS_HOST = 'redis';
    process.env.REDIS_PORT = '6380';
    process.env.REDIS_PASSWORD = '';
    const cfg = configuration();
    expect(cfg.redis.password).toBeUndefined();

    const fakeConfig = {
      get: (key: string) =>
        key === 'redis.host'
          ? cfg.redis.host
          : key === 'redis.port'
            ? cfg.redis.port
            : cfg.redis.password,
    };
    const opts = buildRedisConnectionOptions(fakeConfig as never);
    expect(opts).toEqual({ host: 'redis', port: 6380 });
    expect('password' in opts).toBe(false);
  });

  it('includes password in buildRedisConnectionOptions when REDIS_PASSWORD is non-empty', () => {
    process.env.REDIS_HOST = 'redis';
    process.env.REDIS_PORT = '6379';
    process.env.REDIS_PASSWORD = 'strong_redis_password';
    const cfg = configuration();
    const fakeConfig = {
      get: (key: string) =>
        key === 'redis.host'
          ? cfg.redis.host
          : key === 'redis.port'
            ? cfg.redis.port
            : cfg.redis.password,
    };
    expect(buildRedisConnectionOptions(fakeConfig as never)).toEqual({
      host: 'redis',
      port: 6379,
      password: 'strong_redis_password',
    });
  });

  it('trims surrounding whitespace on non-empty REDIS_PASSWORD', () => {
    const parsed = validateEnv({
      ...baseRequiredEnv,
      REDIS_PASSWORD: '  secret_pass  ',
    });
    expect(parsed.REDIS_PASSWORD).toBe('secret_pass');

    process.env.REDIS_PASSWORD = '  secret_pass  ';
    expect(configuration().redis.password).toBe('secret_pass');
  });

  it('accepts Vercel Marketplace style PORT, DATABASE_URL_POOLED, and rediss:// REDIS_URL without split vars', () => {
    const parsed = validateEnv({
      NODE_ENV: 'production',
      PORT: '80',
      DATABASE_URL: 'postgresql://user:pass@db.prisma.io:5432/postgres',
      DATABASE_URL_POOLED:
        'postgresql://user:pass@pooled.db.prisma.io:6432/postgres?sslmode=require',
      DB_LOG_QUERIES: 'false',
      REDIS_URL: 'rediss://default:upstash_token@us1-redis.upstash.io:6379',
      JWT_ACCESS_SECRET: 'a'.repeat(32),
      JWT_ACCESS_EXPIRES_IN: '15m',
      JWT_REFRESH_SECRET: 'b'.repeat(32),
      JWT_REFRESH_EXPIRES_IN: '7d',
      EXPORT_DIR: '/tmp/exports',
    });

    expect(parsed.PORT).toBe(80);

    process.env.PORT = '80';
    process.env.DATABASE_URL =
      'postgresql://user:pass@db.prisma.io:5432/postgres';
    process.env.DATABASE_URL_POOLED =
      'postgresql://user:pass@pooled.db.prisma.io:6432/postgres?sslmode=require';
    process.env.REDIS_URL =
      'rediss://default:upstash_token@us1-redis.upstash.io:6379';

    const cfg = configuration();
    expect(cfg.app.port).toBe(80);
    expect(cfg.database.url).toBe(
      'postgresql://user:pass@pooled.db.prisma.io:6432/postgres?sslmode=require',
    );

    const fakeSectionConfig = {
      get: (key: string) => (key === 'redis' ? cfg.redis : undefined),
    };
    expect(buildRedisConnectionOptions(fakeSectionConfig as never)).toEqual({
      host: 'us1-redis.upstash.io',
      port: 6379,
      username: 'default',
      password: 'upstash_token',
      tls: {},
    });
  });

  it('rejects malformed REDIS_URL protocol and missing PORT', () => {
    expect(() =>
      validateEnv({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgresql://user:pass@db.prisma.io:5432/postgres',
        DB_LOG_QUERIES: 'false',
        REDIS_URL: 'https://not-redis.example.com',
        JWT_ACCESS_SECRET: 'a'.repeat(32),
        JWT_ACCESS_EXPIRES_IN: '15m',
        JWT_REFRESH_SECRET: 'b'.repeat(32),
        JWT_REFRESH_EXPIRES_IN: '7d',
        EXPORT_DIR: '/tmp/exports',
      }),
    ).toThrow(/PORT|REDIS_URL/);
  });

  it('validates optional ENABLE_EMBEDDED_WORKER enum when provided', () => {
    expect(
      validateEnv({ ...baseRequiredEnv, ENABLE_EMBEDDED_WORKER: 'true' })
        .ENABLE_EMBEDDED_WORKER,
    ).toBe('true');

    expect(() =>
      validateEnv({ ...baseRequiredEnv, ENABLE_EMBEDDED_WORKER: 'yes' }),
    ).toThrow(/ENABLE_EMBEDDED_WORKER/);
  });
});
