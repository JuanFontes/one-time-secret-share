# Configuration and development

[Back to the README](../README.md) · [Local setup](../README.md#quick-start) · [Configuration](#configuration) · [HTTPS](#optional-https-access) · [Key rotation](#key-rotation) · [Upgrades](#upgrading-an-existing-installation) · [Development](#development-and-verification)

## Configuration

Use environment variables or a local `.env`. See [.env.example](../.env.example). Never commit a real key.

| Variable | Default | Purpose |
| --- | --- | --- |
| `SECRET_KEY` | Required | A persistent URL-safe base64 Fernet key encoding 32 random bytes. Use the same key for every process. |
| `PREVIOUS_SECRET_KEYS` | Empty | Comma-separated previous Fernet keys for decryption during rotation. |
| `PUBLIC_ORIGIN` | Local only | Canonical HTTPS origin such as `https://share.example.com`. Use a DNS name or IPv4 host, optional port and no path. HTTP is allowed for localhost and 127.0.0.1. |
| `TRUST_PROXY` | `0` | Set to `1` only behind one trusted proxy that controls the client IP header. |
| `CREATIONS_PER_MINUTE` | `20` | Per-address creation attempts with valid form tokens, including validation failures. |
| `GLOBAL_CREATIONS_PER_MINUTE` | `120` | Shared limit for creation attempts that pass input validation. |
| `PORT` | `5000` | Compose host port bound to 127.0.0.1. |
| `DATABASE_PATH` | `instance/secrets.db` locally | Override for non-Compose runs. Containers use `/data/secrets.db` in the shared volume. |

The application also limits signed reveal attempts to 60 per address per minute. Counters use fixed windows shared by the workers. Clients behind a shared address share a limit. Creation and reveal forms expire after 30 minutes. Reopen the corresponding page to start a new form. A revocation form lasts up to one day and only matters while the link is still active.

## Optional HTTPS access

The default Compose setup is local. To make links reachable from other devices, plan for the following controls. Setting `PUBLIC_ORIGIN` alone does not expose the service.

1. Put a TLS reverse proxy in front of the loopback port. Set `PUBLIC_ORIGIN` to the externally visible HTTPS origin. Forward the original Host header. Redirect HTTP to HTTPS at the proxy. HTTPS mode sets secure cookies and sends HSTS for one year.
2. Keep the backend private. If `TRUST_PROXY=1`, have the trusted proxy set the rightmost `X-Forwarded-For` entry to the actual client IP. Never accept forwarded identity directly from the public internet.
3. Disable logging of paths, referers, request bodies and form data in proxies, traces and analytics. The included Gunicorn access log only records method, response status and duration in microseconds. Do not use the Flask development server publicly.
4. Set edge request limits and a volume quota. Allow the encoded form body up to 100,352 bytes. Monitor disk space, cleanup service status, 429s, 503s and latency. `GET /healthz` checks database accessibility without opening a secret.
5. Keep SQLite on a local filesystem with reliable locking. Compose runs four Gunicorn workers and one cleanup service on the same host. Do not make independent database copies for serving traffic.

## Key rotation

Keep the key outside the database. Losing it can make pending messages unreadable. To rotate it, stop writes, move the old key to `PREVIOUS_SECRET_KEYS`, set a new `SECRET_KEY` and restart all services together. Existing form signatures and sessions will expire. New messages use the new key. Keep the old key for at least the longest remaining link lifetime, up to 24 hours after the last old-key write. Account for any backups before retiring keys.

## Upgrading an existing installation

Only follow these steps if you have existing messages to preserve.

The old Compose configuration stored the database under `app/secrets.db`. Some local runs stored it in the repository root. The new configuration uses a separate volume. **Do not start with an empty volume if you need pending links.**

1. Preserve the original Fernet key outside the checkout before updating. The previously tracked `.env` is now ignored. An old deployment that used random per-process keys cannot recover messages without those keys.
2. Stop all old writers. Make a protected SQLite backup and keep the original for rollback. The example below assumes the old database is at `app/secrets.db`. Run it from the repository root with a new backup filename.

```sh
umask 077
python3 -c 'import sqlite3; src=sqlite3.connect("file:app/secrets.db?mode=ro", uri=True); src.backup(sqlite3.connect("migration.sqlite3"))'
```

3. After updating, configure the original key and build the new image. Import into a **new** volume before the first startup. The command below refuses to overwrite a database.

```sh
docker compose build web
docker compose run --rm --no-deps -T web python -c 'import shutil,sys; shutil.copyfileobj(sys.stdin.buffer,open("/data/secrets.db","xb"))' < migration.sqlite3
docker compose up --detach --wait
```

The first startup converts legacy UUIDs to hashes and UTC timestamps to Unix seconds inside one transaction. Old links still use the original UUID and require explicit confirmation. If migration fails, inspect the backup before retrying. Local Python users can set `DATABASE_PATH` to a protected copy of the old file instead. Secure or remove migration copies according to your retention policy. Do not restore an older backup into live traffic without considering that previously consumed links could become available again.

## Development and verification

Use Python 3.11 or later and run commands from the repository root. If you already have a valid `.env`, skip key generation. Otherwise run the following command once. It refuses to overwrite an existing file.

```sh
python3 - <<'PY'
import base64
import os
import secrets

os.umask(0o077)
key = base64.urlsafe_b64encode(secrets.token_bytes(32)).decode("ascii")
with open(".env", "x") as config:
    config.write(f"SECRET_KEY={key}\n")
PY
```

Create a virtual environment and start Flask.

```sh
python3 -m venv .venv
. .venv/bin/activate
python -m pip install -r requirements-dev.txt
python -m app.main
```

Open [localhost:5000](http://localhost:5000). This server uses port 5000 regardless of the Compose `PORT` setting. By default, Python and Compose use separate databases.

To delete expired records automatically, activate the same virtual environment in a second terminal and start the cleanup process.

```sh
. .venv/bin/activate
python -m flask --app app.main cleanup --watch
```

Alternatively, schedule `python -m flask --app app.main cleanup` once per minute against the same database.

### Verification

Pick the tests that cover your changes. For example, run the storage tests after changing expiration rules.

```sh
python -m pytest -q tests/test_core.py -k expiration
```

The other modules cover [routes](../tests/test_routes.py) and [rendered pages](../tests/test_ui.py). To run all three modules inside an isolated container, use the Docker test stage.

```sh
docker build --target test -t secret-share-test .
docker run --rm --network none secret-share-test
```

The tests use temporary databases and synthetic keys. [CI](../.github/workflows/ci.yml) also starts a disposable Compose instance and runs [a smoke test](../tests/smoke.py) on its local port. The check creates ten messages and races two readers for each after GET and HEAD previews. Each pair must produce exactly one successful reveal. Use a fresh instance with default limits for this check.

### Browser checks

The browser tests use Node.js 24, Google Chrome and a disposable local instance. Use a separate Compose project and an unused port. The following commands assume the project key is already configured and `PUBLIC_ORIGIN` is unset.

```sh
npm ci --prefix tests/browser --ignore-scripts
PORT=51986 docker compose -p secret-share-check up --build --detach --wait
PORT=51986 npm --prefix tests/browser run test:app
PORT=51986 docker compose -p secret-share-check down --volumes
```

The final command deletes only the test project's volume. Reserve that project name for disposable data. The checks exercise narrow layouts, canceled submissions, link expiry, clipboard denial, browser history and single retrieval across two browser sessions. They also run automated axe checks on the main screens. Manual keyboard and screen reader checks still matter.

A sender tab with JavaScript enabled removes its copy and revoke controls when the timer expires. The database enforces expiration independently. During database contention, the cleanup watcher retries on its next one-minute cycle. A single cleanup run still reports lock errors to the caller.

Use `docker compose ps` to check both services. The cleanup health check looks for a successful pass in the last 150 seconds. Its heartbeat lives in the container’s temporary filesystem.

## Project website

The [project page](https://juanfontes.github.io/one-time-secret-share/) is a static walkthrough. Its locker code is fictional. It has no message field or application backend. Only files under [website](../website/) are included in the Pages artifact.

To preview it, run the following command from the repository root.

```sh
python3 -m http.server 51988 --bind 127.0.0.1 --directory website
```

Open [the preview](http://127.0.0.1:51988/). With Node.js 24 and Chrome installed, run the checks in a separate terminal.

```sh
npm ci --prefix tests/browser --ignore-scripts
node --test tests/browser/pages.test.js
```

The [Pages workflow](../.github/workflows/pages.yml) checks screen widths from 320 to 1440 pixels, accessibility, the four screenshots, the interactive example and the Docker instructions. Pull requests run checks only. Successful runs on `main` can publish the site. When updating screenshots, use disposable local messages and exclude active links, keys and real data.

The website serves [Inter](../website/fonts/inter-license.txt), [JetBrains Mono](../website/fonts/jetbrains-mono-license.txt) and [Lucide icons](../website/images/lucide-license.txt) locally.
