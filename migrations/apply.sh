#!/usr/bin/env bash
# Apply Phase 0 migrations to Neon (or any Postgres).
# Usage:
#   export DATABASE_URL='postgresql://…'
#   ./migrations/apply.sh
set -euo pipefail

if [[ -z "${DATABASE_URL:-}" ]]; then
  echo "DATABASE_URL is required" >&2
  exit 1
fi

ROOT="$(cd "$(dirname "$0")" && pwd)"
for f in "$ROOT"/0*.sql; do
  echo "→ Applying $(basename "$f")"
  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f "$f"
done
echo "✓ Phase 0 migrations applied"
