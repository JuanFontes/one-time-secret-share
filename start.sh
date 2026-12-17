#!/bin/sh
# Run from any directory. Do not overwrite an existing key or print it.
set -eu
cd "$(dirname "$0")"
docker compose version >/dev/null

if [ -z "${SECRET_KEY:-}" ] && [ ! -e .env ]; then
    key=$(docker run --rm --network none python:3.11-slim python -c \
        'import base64, secrets; print(base64.urlsafe_b64encode(secrets.token_bytes(32)).decode())')
    [ -n "$key" ] || exit 1
    (umask 077; set -C; printf 'SECRET_KEY=%s\n' "$key" > .env)
    unset key
    echo "Created a private .env file. Keep it for future starts."
fi

docker compose up --build --detach --wait --wait-timeout 90
address=$(docker compose port web 5000)
printf '\nOpen http://%s\nStop with docker compose down\n' "$address"
