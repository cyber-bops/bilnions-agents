#!/usr/bin/env sh
# Start the local test database and wait until it accepts connections.
# Usage: ./scripts/test-db.sh [up|down]
set -eu
cd "$(dirname "$0")/.."
case "${1:-up}" in
  up)
    docker compose -f docker-compose.test.yml up -d --wait
    echo "Test Postgres ready at postgres://za:za@localhost:5432/zome_agents_test"
    ;;
  down)
    docker compose -f docker-compose.test.yml down -v
    ;;
  *)
    echo "Usage: $0 [up|down]" >&2
    exit 2
    ;;
esac
