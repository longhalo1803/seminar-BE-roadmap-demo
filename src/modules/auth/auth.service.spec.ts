import { HttpStatus } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Role } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '../../common/constants/error-codes.enum.js';
import { AppException } from '../../common/exceptions/app.exception.js';
import type { PrismaService } from '../../database/prisma.service.js';
import { AuthService } from './auth.service.js';

function createAuthService(txMocks: {
  updateMany: ReturnType<typeof vi.fn>;
  findUnique: ReturnType<typeof vi.fn>;
  findUniqueOrThrow: ReturnType<typeof vi.fn>;
  create: ReturnType<typeof vi.fn>;
  update: ReturnType<typeof vi.fn>;
}) {
  const outerUpdateMany = vi.fn().mockResolvedValue({ count: 1 });
  const prisma = {
    $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({ refreshToken: txMocks }),
    ),
    refreshToken: {
      updateMany: outerUpdateMany,
    },
  } as unknown as PrismaService;

  const jwtService = {
    verifyAsync: vi.fn().mockResolvedValue({ sub: 7, familyId: 'fam-1', jti: 'jti-1' }),
    signAsync: vi
      .fn()
      .mockResolvedValueOnce('new-access-token')
      .mockResolvedValueOnce('new-refresh-token'),
  } as unknown as JwtService;

  const configService = {
    getOrThrow: vi.fn((key: string) =>
      key === 'jwt.refreshSecret' ? 'refresh_secret_32_chars_minimum_ok' : 'access_secret_32_chars_minimum_ok',
    ),
    get: vi.fn((key: string) => (key === 'jwt.accessExpiresIn' ? '15m' : '7d')),
  } as unknown as ConfigService;

  return {
    service: new AuthService(prisma, jwtService, configService),
    outerUpdateMany,
  };
}

describe('AuthService.refreshTokens', () => {
  it('atomically claims active token and rotates to a new pair', async () => {
    const txMocks = {
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      findUnique: vi.fn(),
      findUniqueOrThrow: vi.fn().mockResolvedValue({
        id: 10,
        userId: 7,
        familyId: 'fam-1',
        user: { id: 7, email: 'member@taskflow.local', fullName: 'Member', role: Role.MEMBER },
      }),
      create: vi.fn().mockResolvedValue({ id: 11 }),
      update: vi.fn().mockResolvedValue({ id: 10 }),
    };

    const { service, outerUpdateMany } = createAuthService(txMocks);
    const result = await service.refreshTokens('valid-refresh-token');

    expect(result).toEqual({
      accessToken: 'new-access-token',
      refreshToken: 'new-refresh-token',
    });
    expect(txMocks.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ isRevoked: false }),
        data: { isRevoked: true },
      }),
    );
    expect(txMocks.update).toHaveBeenCalledWith({
      where: { id: 10 },
      data: { replacedByTokenId: 11 },
    });
    expect(outerUpdateMany).not.toHaveBeenCalled();
  });

  it('triggers reuse detection and revokes all user sessions when token was already claimed/revoked concurrently', async () => {
    const txMocks = {
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      findUnique: vi.fn().mockResolvedValue({
        userId: 7,
        isRevoked: true,
        expiresAt: new Date(Date.now() + 60_000),
      }),
      findUniqueOrThrow: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    };

    const { service, outerUpdateMany } = createAuthService(txMocks);

    await expect(service.refreshTokens('reused-refresh-token')).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof AppException &&
        err.errorCode === ErrorCode.AUTH_TOKEN_REUSE_DETECTED &&
        err.getStatus() === HttpStatus.UNAUTHORIZED,
    );

    expect(outerUpdateMany).toHaveBeenCalledWith({
      where: { userId: 7, isRevoked: false },
      data: { isRevoked: true },
    });
    expect(txMocks.create).not.toHaveBeenCalled();
  });
});
