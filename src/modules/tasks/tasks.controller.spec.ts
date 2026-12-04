import { HttpStatus } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Role } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import { ErrorCode } from '../../common/constants/error-codes.enum.js';
import { AppException } from '../../common/exceptions/app.exception.js';
import { RolesGuard } from '../../common/guards/roles.guard.js';
import { TasksController } from './tasks.controller.js';

function mockContext(role: Role): ExecutionContext {
  return {
    getHandler: () => TasksController.prototype.demoExplain,
    getClass: () => TasksController,
    switchToHttp: () => ({
      getRequest: () => ({ user: { sub: 1, email: 'u@taskflow.local', role } }),
    }),
  } as unknown as ExecutionContext;
}

describe('TasksController.demoExplain RBAC', () => {
  const guard = new RolesGuard(new Reflector());

  it('rejects MEMBER with 403 AUTH_FORBIDDEN', () => {
    expect(() => guard.canActivate(mockContext(Role.MEMBER))).toThrowError(
      AppException,
    );
    try {
      guard.canActivate(mockContext(Role.MEMBER));
    } catch (err) {
      expect((err as AppException).errorCode).toBe(ErrorCode.AUTH_FORBIDDEN);
      expect((err as AppException).getStatus()).toBe(HttpStatus.FORBIDDEN);
    }
  });

  it('allows ADMIN and MANAGER', () => {
    expect(guard.canActivate(mockContext(Role.ADMIN))).toBe(true);
    expect(guard.canActivate(mockContext(Role.MANAGER))).toBe(true);
  });
});
