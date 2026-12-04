import { SetMetadata } from '@nestjs/common';
import { Role } from '@prisma/client';

export const ROLES_KEY = 'roles';

/**
 * Khai báo danh sách vai trò (ADMIN, MANAGER, MEMBER) được phép gọi route.
 * Kết hợp với RolesGuard toàn cục để trả 403 Forbidden nếu vượt quyền.
 */
export const Roles = (...roles: Role[]) => SetMetadata(ROLES_KEY, roles);
