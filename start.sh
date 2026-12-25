#!/bin/sh
# Compatibility entry point for existing checkouts and v2 release notes.
set -eu
cd "$(dirname "$0")"
docker compose version >/dev/null
docker compose up --build --detach --wait --wait-timeout 90
address=$(docker compose exec -T web sh -c 'echo "${PUBLIC_ORIGIN:-http://127.0.0.1:$PORT}"')
printf '\nOpen %s\nStop with docker compose down\n' "$address"
