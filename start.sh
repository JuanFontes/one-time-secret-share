#!/bin/sh
# The server creates its key inside the persistent volume on first start.
set -eu
cd "$(dirname "$0")"
docker compose version >/dev/null
docker compose up --build --detach --wait --wait-timeout 90
address=$(docker compose exec -T web sh -c 'echo "${PUBLIC_ORIGIN:-http://127.0.0.1:$PORT}"')
printf '\nOpen %s\nStop with docker compose down\n' "$address"
