#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
cd "${ROOT_DIR}"

if [ -f .env ]; then
  set -a
  # shellcheck disable=SC1091
  . ./.env
  set +a
fi

DB_USER="${DATABASE_USERNAME:-${POSTGRES_USER:-taskflow}}"
DB_NAME="${DATABASE_NAME:-${POSTGRES_DB:-taskflow_db}}"

echo "[1/4] Khôi phục đầy đủ Index trên bảng tasks (CREATE INDEX CONCURRENTLY)..."
docker compose exec -T postgres psql -U "${DB_USER}" -d "${DB_NAME}" -v ON_ERROR_STOP=1 -c \
  'DROP INDEX IF EXISTS idx_tasks_wrong_order;'
docker compose exec -T postgres psql -U "${DB_USER}" -d "${DB_NAME}" -v ON_ERROR_STOP=1 -c \
  'CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_tasks_project_status_created_id ON tasks (project_id, status, created_at DESC, id DESC);'
docker compose exec -T postgres psql -U "${DB_USER}" -d "${DB_NAME}" -v ON_ERROR_STOP=1 -c \
  'CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_tasks_assignee_status ON tasks (assignee_id, status);'
docker compose exec -T postgres psql -U "${DB_USER}" -d "${DB_NAME}" -v ON_ERROR_STOP=1 -c \
  'CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_tasks_created_id ON tasks (created_at DESC, id DESC);'
docker compose exec -T postgres psql -U "${DB_USER}" -d "${DB_NAME}" -v ON_ERROR_STOP=1 -c \
  'ANALYZE tasks;'

echo "[2/4] Đưa Task #1, task_logs, projects.task_count và user mẫu về trạng thái sạch..."
docker compose exec -T postgres psql -U "${DB_USER}" -d "${DB_NAME}" -v ON_ERROR_STOP=1 <<'SQL'
UPDATE tasks SET status = 'TODO' WHERE id = 1;
DELETE FROM task_logs
WHERE task_id = 1
  AND id NOT IN (
    SELECT id FROM task_logs WHERE task_id = 1 ORDER BY id ASC LIMIT 2
  );
UPDATE projects p
SET task_count = COALESCE((SELECT COUNT(*)::int FROM tasks t WHERE t.project_id = p.id), 0);
DELETE FROM users WHERE email LIKE 'hocvien_%@taskflow.local';
SQL

echo "[3/4] Xóa sạch bộ nhớ đệm Redis (FLUSHALL)..."
docker compose exec -T -e REDISCLI_AUTH="${REDIS_PASSWORD:-taskflow_redis_dev}" redis redis-cli FLUSHALL

echo "[4/4] Kiểm tra trạng thái sau reset:"
docker compose exec -T postgres psql -U "${DB_USER}" -d "${DB_NAME}" -v ON_ERROR_STOP=1 \
  -c '\di *tasks*' \
  -c 'SELECT id, status FROM tasks WHERE id = 1;' \
  -c 'SELECT id, name, task_count FROM projects WHERE id = 1;'
docker compose exec -T -e REDISCLI_AUTH="${REDIS_PASSWORD:-taskflow_redis_dev}" redis redis-cli DBSIZE
