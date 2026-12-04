import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma, Role } from '@prisma/client';
import { ErrorCode } from '../../common/constants/error-codes.enum.js';
import type { AuthenticatedUser } from '../../common/decorators/current-user.decorator.js';
import { AppException } from '../../common/exceptions/app.exception.js';
import { PrismaService } from '../../database/prisma.service.js';
import { ProjectsService } from '../projects/projects.service.js';
import type {
  CreateTaskDto,
  DemoExplainQueryDto,
  QueryTasksDto,
  UpdateTaskStatusDto,
} from './dto/task.dto.js';
import { decodeTaskCursor, encodeTaskCursor } from './utils/cursor.util.js';

/**
 * Nghiệp vụ quản lý công việc:
 * 1. Phân quyền theo dữ liệu (Ownership): MEMBER chỉ xem và đổi trạng thái công việc của chính mình.
 * 2. Phân trang Keyset/Cursor trên 500.000 dòng (nhanh ngang trang đầu, không chạy COUNT(*)).
 * 3. Transaction nguyên tử khi đổi trạng thái + ghi lịch sử task_logs (lỗi 1 bước là rollback toàn bộ).
 * 4. Xóa cache thống kê dự án CHỈ SAU KHI DB đã commit thành công.
 */
@Injectable()
export class TasksService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly projectsService: ProjectsService,
  ) {}

  async create(dto: CreateTaskDto) {
    const project = await this.prisma.project.findUnique({
      where: { id: dto.projectId },
      select: { id: true },
    });

    if (!project) {
      throw new AppException(
        ErrorCode.RESOURCE_NOT_FOUND,
        `Không tìm thấy dự án #${dto.projectId}`,
        HttpStatus.NOT_FOUND,
      );
    }

    if (dto.assigneeId !== undefined) {
      const assignee = await this.prisma.user.findUnique({
        where: { id: dto.assigneeId },
        select: { id: true },
      });
      if (!assignee) {
        throw new AppException(
          ErrorCode.RESOURCE_NOT_FOUND,
          `Không tìm thấy người phụ trách #${dto.assigneeId}`,
          HttpStatus.NOT_FOUND,
        );
      }
    }

    const task = await this.prisma.task.create({
      data: {
        projectId: dto.projectId,
        assigneeId: dto.assigneeId,
        title: dto.title,
        description: dto.description,
        priority: dto.priority,
        deadline: dto.deadline ? new Date(dto.deadline) : undefined,
      },
    });

    // Tự động làm mới thống kê dự án trên Redis
    await this.projectsService.invalidateProjectStatsCache(task.projectId);
    return task;
  }

  async findAll(user: AuthenticatedUser, query: QueryTasksDto) {
    const where: Prisma.TaskWhereInput = {};

    // Kiểm tra quyền sở hữu: MEMBER chỉ được xem công việc giao cho chính mình
    if (user.role === Role.MEMBER) {
      if (query.assigneeId !== undefined && query.assigneeId !== user.sub) {
        throw new AppException(
          ErrorCode.AUTH_FORBIDDEN,
          'MEMBER chỉ được xem công việc được giao cho chính mình',
          HttpStatus.FORBIDDEN,
        );
      }
      where.assigneeId = user.sub;
    } else if (query.assigneeId !== undefined) {
      where.assigneeId = query.assigneeId;
    }

    if (query.projectId !== undefined) where.projectId = query.projectId;
    if (query.status !== undefined) where.status = query.status;
    if (query.priority !== undefined) where.priority = query.priority;

    const limit = query.limit ?? 20;

    // [Nhánh đối chứng Seminar]: Offset pagination bị chậm rõ rệt ở trang sâu (ví dụ page=5000)
    if (query.mode === 'offset') {
      const page = query.page ?? 1;
      const skip = (page - 1) * limit;
      const sortBy = query.sortBy ?? 'createdAt';
      const unstableSort = query.unstableSort === 'true';

      const orderBy: Prisma.TaskOrderByWithRelationInput[] =
        sortBy === 'priority'
          ? unstableSort
            ? [{ priority: 'desc' }]
            : [{ priority: 'desc' }, { id: 'desc' }]
          : [{ createdAt: 'desc' }, { id: 'desc' }];

      const items = await this.prisma.task.findMany({
        where,
        orderBy,
        skip,
        take: limit,
        select: {
          id: true,
          projectId: true,
          assigneeId: true,
          title: true,
          priority: true,
          status: true,
          deadline: true,
          createdAt: true,
        },
      });

      return {
        data: items,
        meta: {
          mode: 'offset',
          page,
          limit,
          sortBy,
          unstableSort,
        },
      };
    }

    // [Nhánh chuẩn Senior]: Keyset/Cursor pagination
    // Nhảy thẳng vào mốc (createdAt, id) trên Composite Index idx_tasks_project_status_created_id
    if (query.cursor) {
      const decoded = decodeTaskCursor(query.cursor);
      where.AND = [
        {
          OR: [
            { createdAt: { lt: decoded.createdAt } },
            {
              createdAt: decoded.createdAt,
              id: { lt: decoded.id },
            },
          ],
        },
      ];
    }

    // Lấy dư 1 bản ghi (limit + 1) để biết còn trang tiếp theo hay không mà KHÔNG cần chạy COUNT(*)
    const rows = await this.prisma.task.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      select: {
        id: true,
        projectId: true,
        assigneeId: true,
        title: true,
        priority: true,
        status: true,
        deadline: true,
        createdAt: true,
      },
    });

    const hasNextPage = rows.length > limit;
    const items = hasNextPage ? rows.slice(0, limit) : rows;
    const lastItem = items[items.length - 1];
    const nextCursor =
      hasNextPage && lastItem
        ? encodeTaskCursor({ createdAt: lastItem.createdAt, id: lastItem.id })
        : null;

    return {
      data: items,
      meta: {
        mode: 'cursor',
        limit,
        hasNextPage,
        nextCursor,
      },
    };
  }

  async updateStatus(
    taskId: number,
    user: AuthenticatedUser,
    dto: UpdateTaskStatusDto,
  ) {
    // Bọc cả 2 thao tác (cập nhật task + ghi task_logs) trong cùng 1 Interactive Transaction.
    // Luôn dùng `tx` (KHÔNG dùng `this.prisma`) bên trong callback để đảm bảo rollback đúng.
    const result = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.task.findUnique({
        where: { id: taskId },
      });

      if (!existing) {
        throw new AppException(
          ErrorCode.RESOURCE_NOT_FOUND,
          `Không tìm thấy công việc #${taskId}`,
          HttpStatus.NOT_FOUND,
        );
      }

      if (user.role === Role.MEMBER && existing.assigneeId !== user.sub) {
        throw new AppException(
          ErrorCode.AUTH_FORBIDDEN,
          'MEMBER chỉ được cập nhật trạng thái công việc của chính mình',
          HttpStatus.FORBIDDEN,
        );
      }

      if (existing.status === dto.status && !dto.simulateError) {
        return { task: existing, changed: false };
      }

      const updatedTask = await tx.task.update({
        where: { id: taskId },
        data: { status: dto.status },
      });

      // Nhánh giả lập lỗi phục vụ Demo Seminar: chứng minh bước update task ở trên bị rollback sạch
      if (dto.simulateError) {
        throw new AppException(
          ErrorCode.INTERNAL_SERVER_ERROR,
          'Giả lập lỗi giữa Transaction để kiểm chứng Rollback',
          HttpStatus.BAD_REQUEST,
        );
      }

      await tx.taskLog.create({
        data: {
          taskId: existing.id,
          changedById: user.sub,
          oldStatus: existing.status,
          newStatus: dto.status,
        },
      });

      return { task: updatedTask, changed: true };
    });

    // CHỈ xóa cache Redis SAU KHI transaction PostgreSQL đã commit thành công
    if (result.changed) {
      await this.projectsService.invalidateProjectStatsCache(
        result.task.projectId,
      );
    }

    return result.task;
  }

  async remove(taskId: number) {
    const existing = await this.prisma.task.findUnique({
      where: { id: taskId },
      select: { id: true, projectId: true },
    });

    if (!existing) {
      throw new AppException(
        ErrorCode.RESOURCE_NOT_FOUND,
        `Không tìm thấy công việc #${taskId}`,
        HttpStatus.NOT_FOUND,
      );
    }

    await this.prisma.task.delete({ where: { id: taskId } });
    await this.projectsService.invalidateProjectStatsCache(existing.projectId);

    return { deletedId: existing.id };
  }

  /**
   * Chạy trực tiếp EXPLAIN (ANALYZE, BUFFERS) trên 500.000 dòng thật để đối chứng Pitfall 02:
   * - func_wrap: bọc hàm (created_at AT TIME ZONE 'UTC')::date -> làm mù Index, lọc bỏ ~235k dòng thừa.
   * - range_opt: so sánh khoảng >= / < trực tiếp trên created_at -> nhảy thẳng qua idx_tasks_created_id (0 dòng thừa).
   */
  async demoExplain(dto: DemoExplainQueryDto) {
    const startUtc = new Date(`${dto.date}T00:00:00.000Z`);
    const endUtc = new Date(startUtc.getTime() + 24 * 60 * 60 * 1000);
    const startIso = startUtc.toISOString();
    const endIso = endUtc.toISOString();

    const rows =
      dto.mode === 'func_wrap'
        ? await this.prisma.$queryRaw<Array<{ 'QUERY PLAN': string }>>`
            EXPLAIN (ANALYZE, BUFFERS)
            SELECT id, project_id, status, created_at
            FROM tasks
            WHERE (created_at AT TIME ZONE 'UTC')::date = ${dto.date}::date
            ORDER BY created_at DESC, id DESC
            LIMIT 20
          `
        : await this.prisma.$queryRaw<Array<{ 'QUERY PLAN': string }>>`
            EXPLAIN (ANALYZE, BUFFERS)
            SELECT id, project_id, status, created_at
            FROM tasks
            WHERE created_at >= ${startIso}::timestamptz
              AND created_at < ${endIso}::timestamptz
            ORDER BY created_at DESC, id DESC
            LIMIT 20
          `;

    const planLines = rows.map((row) => row['QUERY PLAN']);
    const joined = planLines.join('\n');

    const execMatch = /Execution Time:\s+([\d.]+)\s+ms/.exec(joined);
    const planMatch = /Planning Time:\s+([\d.]+)\s+ms/.exec(joined);
    const hitMatch = /Buffers:\s+shared\s+hit=(\d+)/.exec(joined);
    const readMatch = /Buffers:.*read=(\d+)/.exec(joined);
    const removedMatch = /Rows Removed by Filter:\s+(\d+)/.exec(joined);
    const loopsMatch = /->\s+[^\n]*loops=(\d+)/.exec(joined);
    const scanMatch =
      /->\s+(Parallel Seq Scan|Seq Scan|Bitmap Heap Scan|Index Only Scan|Index Scan)[^\n(]*/.exec(
        joined,
      );

    const sql =
      dto.mode === 'func_wrap'
        ? `SELECT id, project_id, status, created_at FROM tasks WHERE (created_at AT TIME ZONE 'UTC')::date = DATE '${dto.date}' ORDER BY created_at DESC, id DESC LIMIT 20`
        : `SELECT id, project_id, status, created_at FROM tasks WHERE created_at >= '${startIso}' AND created_at < '${endIso}' ORDER BY created_at DESC, id DESC LIMIT 20`;

    return {
      mode: dto.mode,
      date: dto.date,
      sql,
      metrics: {
        scanType: scanMatch ? scanMatch[1].trim() : 'Unknown',
        executionTimeMs: execMatch ? Number(execMatch[1]) : 0,
        planningTimeMs: planMatch ? Number(planMatch[1]) : 0,
        buffersHit: hitMatch ? Number(hitMatch[1]) : 0,
        buffersRead: readMatch ? Number(readMatch[1]) : 0,
        rowsRemovedByFilter: removedMatch ? Number(removedMatch[1]) : 0,
        loops: loopsMatch ? Number(loopsMatch[1]) : 1,
      },
      planLines,
    };
  }
}
