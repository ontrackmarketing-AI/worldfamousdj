#!/usr/bin/env bash
# Ephemeral GitHub service only; never point this at a persistent or production cluster.
set -euo pipefail
: "${PGPASSWORD:?Set the ephemeral service password}"
export PGHOST=127.0.0.1 PGPORT=5432 PGUSER=postgres
psql -d postgres -v ON_ERROR_STOP=1 -f docker/init-roles.sql
for db in wfdj_d2 wfdj_d5 wfdj_d5proof; do
  if psql -d postgres -Atc "SELECT 1 FROM pg_database WHERE datname='$db'" | grep -q 1; then
    echo "Refusing existing database $db" >&2; exit 1
  fi
  createdb "$db"
  export DATABASE_URL_DIRECT="postgresql://postgres:${PGPASSWORD}@127.0.0.1:5432/${db}"
  npm run db:migrate
done
version=$(psql -d wfdj_d2 -Atc "SELECT extversion FROM pg_extension WHERE extname='vector'")
printf 'pgvector version: %s\n' "$version"
psql -d wfdj_d2 -v ON_ERROR_STOP=1 -c "SET hnsw.iterative_scan = 'strict_order'"
export D2_TEST_DATABASE_URL="postgresql://postgres:${PGPASSWORD}@127.0.0.1:5432/wfdj_d2"
npx tsx scripts/d2-retrieval-fixture.ts
npx tsx scripts/d2-corpus-fixture.ts
npx tsx scripts/d2-audio-rehydration-fixture.ts
export D5_TEST_DATABASE_URL="postgresql://postgres:${PGPASSWORD}@127.0.0.1:5432/wfdj_d5"
export D5_PROOF_DATABASE_URL="postgresql://postgres:${PGPASSWORD}@127.0.0.1:5432/wfdj_d5proof"
npx tsx tests/learning/d5-decay-real.ts
npx tsx tests/learning/d5-proof-real.ts
npx tsx tests/learning/d5-promotion-atomic-real.ts
