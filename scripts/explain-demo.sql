\echo '========================================================================'
\echo '1. BEFORE: Xoa Composite Index -> Parallel Seq Scan + Sort tren 500k rows'
\echo '========================================================================'
DROP INDEX IF EXISTS idx_tasks_project_status_created_id;
DROP INDEX IF EXISTS idx_tasks_created_id;
DROP INDEX IF EXISTS idx_tasks_wrong_order;
ANALYZE tasks;

\o /dev/null
SELECT id, project_id, assignee_id, title, priority, status, created_at
FROM tasks
WHERE project_id = 1 AND status = 'IN_PROGRESS'
ORDER BY created_at DESC, id DESC
LIMIT 20;
\o

EXPLAIN (ANALYZE, BUFFERS)
SELECT id, project_id, assignee_id, title, priority, status, created_at
FROM tasks
WHERE project_id = 1 AND status = 'IN_PROGRESS'
ORDER BY created_at DESC, id DESC
LIMIT 20;

\echo ''
\echo '========================================================================'
\echo '2. TRAP: Dat sai thu tu cot Composite Index (created_at DESC truoc project_id)'
\echo '========================================================================'
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_tasks_wrong_order
  ON tasks (created_at DESC, project_id, status);
ANALYZE tasks;

\o /dev/null
SELECT id, project_id, assignee_id, title, priority, status, created_at
FROM tasks
WHERE project_id = 1 AND status = 'IN_PROGRESS'
ORDER BY created_at DESC, id DESC
LIMIT 20;
\o

EXPLAIN (ANALYZE, BUFFERS)
SELECT id, project_id, assignee_id, title, priority, status, created_at
FROM tasks
WHERE project_id = 1 AND status = 'IN_PROGRESS'
ORDER BY created_at DESC, id DESC
LIMIT 20;

DROP INDEX IF EXISTS idx_tasks_wrong_order;

\echo ''
\echo '========================================================================'
\echo '3. AFTER: Composite Index dung thu tu (project_id, status, created_at DESC, id DESC)'
\echo '========================================================================'
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_tasks_project_status_created_id
  ON tasks (project_id, status, created_at DESC, id DESC);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_tasks_created_id
  ON tasks (created_at DESC, id DESC);
ANALYZE tasks;

\o /dev/null
SELECT id, project_id, assignee_id, title, priority, status, created_at
FROM tasks
WHERE project_id = 1 AND status = 'IN_PROGRESS'
ORDER BY created_at DESC, id DESC
LIMIT 20;
\o

EXPLAIN (ANALYZE, BUFFERS)
SELECT id, project_id, assignee_id, title, priority, status, created_at
FROM tasks
WHERE project_id = 1 AND status = 'IN_PROGRESS'
ORDER BY created_at DESC, id DESC
LIMIT 20;

\echo ''
\echo '========================================================================'
\echo '4. TRAP B: Boc ham DATE(created_at) lam mu Index vs so sanh khoang >= / <'
\echo '========================================================================'
EXPLAIN (ANALYZE, BUFFERS)
SELECT id, project_id, status, created_at
FROM tasks
WHERE (created_at AT TIME ZONE 'UTC')::date = DATE '2026-06-15'
ORDER BY created_at DESC, id DESC
LIMIT 20;

EXPLAIN (ANALYZE, BUFFERS)
SELECT id, project_id, status, created_at
FROM tasks
WHERE created_at >= TIMESTAMPTZ '2026-06-15 00:00:00+00'
  AND created_at <  TIMESTAMPTZ '2026-06-16 00:00:00+00'
ORDER BY created_at DESC, id DESC
LIMIT 20;
