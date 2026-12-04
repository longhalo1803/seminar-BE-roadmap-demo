.PHONY: up seed demo-reset demo-explain

up:
	docker compose up -d --build

seed:
	docker compose exec -T api npx tsx prisma/seed.ts

demo-reset:
	bash scripts/demo-reset.sh

demo-explain:
	bash -c 'set -a; [ -f .env ] && . ./.env; set +a; docker compose exec -T postgres psql -U "$${DATABASE_USERNAME:-$${POSTGRES_USER:-taskflow}}" -d "$${DATABASE_NAME:-$${POSTGRES_DB:-taskflow_db}}" -v ON_ERROR_STOP=1 -f - < scripts/explain-demo.sql'
