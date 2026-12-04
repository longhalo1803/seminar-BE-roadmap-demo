import { Role } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../../database/prisma.service.js';
import type { ProjectsService } from '../projects/projects.service.js';
import { TasksService } from './tasks.service.js';

describe('TasksService offset sort stability', () => {
  const adminUser = {
    sub: 1,
    email: 'admin@taskflow.local',
    role: Role.ADMIN,
  };
  const projectsService = {
    invalidateProjectStatsCache: vi.fn(),
  } as unknown as ProjectsService;

  it('omits id tie-breaker when sortBy=priority and unstableSort=true', async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    const prisma = { task: { findMany } } as unknown as PrismaService;
    const service = new TasksService(prisma, projectsService);

    const res = await service.findAll(adminUser, {
      projectId: 1,
      mode: 'offset',
      page: 1,
      limit: 10,
      sortBy: 'priority',
      unstableSort: 'true',
    });

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        orderBy: [{ priority: 'desc' }],
      }),
    );
    expect(res.meta).toMatchObject({
      sortBy: 'priority',
      unstableSort: true,
    });
  });

  it('includes id desc tie-breaker when sortBy=priority and unstableSort=false', async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    const prisma = { task: { findMany } } as unknown as PrismaService;
    const service = new TasksService(prisma, projectsService);

    const res = await service.findAll(adminUser, {
      projectId: 1,
      mode: 'offset',
      page: 1,
      limit: 10,
      sortBy: 'priority',
      unstableSort: 'false',
    });

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        orderBy: [{ priority: 'desc' }, { id: 'desc' }],
      }),
    );
    expect(res.meta).toMatchObject({
      sortBy: 'priority',
      unstableSort: false,
    });
  });

  it('parses EXPLAIN (ANALYZE, BUFFERS) metrics for func_wrap mode', async () => {
    const $queryRaw = vi.fn().mockResolvedValue([
      {
        'QUERY PLAN':
          'Limit  (cost=0.42..309.95 rows=20 width=20) (actual time=71.028..71.042 rows=20 loops=1)',
      },
      { 'QUERY PLAN': '  Buffers: shared hit=4888' },
      {
        'QUERY PLAN':
          '  ->  Index Scan using idx_tasks_created_id on tasks  (actual time=71.026..71.033 rows=20 loops=1)',
      },
      { 'QUERY PLAN': '        Rows Removed by Filter: 235755' },
      { 'QUERY PLAN': 'Planning Time: 0.951 ms' },
      { 'QUERY PLAN': 'Execution Time: 71.095 ms' },
    ]);
    const prisma = { $queryRaw } as unknown as PrismaService;
    const service = new TasksService(prisma, projectsService);

    const res = await service.demoExplain({
      mode: 'func_wrap',
      date: '2026-06-15',
    });

    expect($queryRaw).toHaveBeenCalledOnce();
    expect(res.mode).toBe('func_wrap');
    expect(res.metrics).toMatchObject({
      scanType: 'Index Scan',
      executionTimeMs: 71.095,
      planningTimeMs: 0.951,
      buffersHit: 4888,
      rowsRemovedByFilter: 235755,
      loops: 1,
    });
  });
});
