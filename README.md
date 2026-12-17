# One-Time Secret Share

Share a short text message through a link that allows **one successful server-side retrieval**. Opening a link displays a confirmation page. Only choosing **Reveal secret** retrieves and deletes the message.

## Quick start

Use Docker Compose v2 and Python 3.11 or later. For an existing installation, [read the upgrade notes](#upgrading-an-existing-installation) before starting the new version.

Generate a Fernet key **once** for a new installation. This command creates a private `.env` and fails if the file already exists.

```sh
umask 077
python3 -c 'import secrets; open(".env", "x").write("SECRET_KEY=" + secrets.token_urlsafe(32) + "=\n")'
docker compose up --build --detach --wait
```

Open [localhost:5000](http://localhost:5000). If the port is busy, set `PORT=5050` in `.env` and use that port instead. The default address is for use on this computer. Sharing with another device requires a reachable [public origin](#public-deployment).

To stop the services while keeping the database, run `docker compose down`. Removing the volume also removes any unopened messages.

## Sharing a message

1. Enter up to 16,384 UTF-8 bytes. Choose 1 minute, 10 minutes, 1 hour or 1 day. Ten minutes is the default.
2. Select **Create link**. Copy the link and send it through a trusted channel. The sender can revoke an unused link from this result page in the same browser session.
3. The recipient opens the link and chooses **Reveal secret**. Copy what you need before leaving the page. Expired, used, unknown and revoked links show the same unavailable message on a reveal attempt.

Line endings are normalized to LF. Leading and trailing whitespace are preserved. Blank messages and null characters are rejected. Cookies are required for signed form submissions. JavaScript adds the byte counter, clipboard controls, local time and history protection. Without it, use manual selection and copying.

## Privacy and delivery limits

- Anyone with the link can reveal the message. GET and HEAD previews do not consume it. A client that submits the confirmation form **can** consume it.
- The server sees plaintext during creation and retrieval. Fernet encrypts stored messages. SQLite stores hashes of link and revocation tokens. The key and database together allow decryption.
- A write transaction serializes retrievals. A decryption or commit failure rolls back the deletion. If the connection drops **after** commit, the message may be gone before the recipient sees it. Ask the sender for another link.
- Responses use `no-store`. The browser script clears sensitive fields on exit and replaces result and reveal entries with a neutral page. This cannot erase clipboard history, saved copies, screenshots, browser extensions or earlier backups.
- Expiration is enforced during retrieval. The Compose cleanup service checks once per minute and deletes expired records in batches. Downtime, contention and backups can extend physical retention. Deletion does not guarantee forensic erasure.

## Configuration

Use environment variables or a local `.env`. See [.env.example](.env.example). Never commit a real key.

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

### Public deployment

1. Put a TLS reverse proxy in front of the loopback port. Set `PUBLIC_ORIGIN` to the externally visible HTTPS origin. Forward the original Host header. Redirect HTTP to HTTPS at the proxy. HTTPS mode sets secure cookies and sends HSTS for one year.
2. Keep the backend private. If `TRUST_PROXY=1`, have the trusted proxy set the rightmost `X-Forwarded-For` entry to the actual client IP. Never accept forwarded identity directly from the public internet.
3. Disable logging of paths, referers, request bodies and form data in proxies, traces and analytics. The included Gunicorn access log only records method, response status and duration in microseconds. Do not use the Flask development server publicly.
4. Set edge request limits and a volume quota. Allow the encoded form body up to 100,352 bytes. Monitor disk space, cleanup service status, 429s, 503s and latency. `GET /healthz` checks database accessibility without opening a secret.
5. Keep SQLite on a local filesystem with reliable locking. The supplied deployment uses four Gunicorn workers and one cleanup service on the same host. Do not make independent database copies for serving traffic.

### Key rotation

Keep the key outside the database. Losing it can make pending messages unreadable. To rotate it, stop writes, move the old key to `PREVIOUS_SECRET_KEYS`, set a new `SECRET_KEY` and restart all services together. Existing form signatures and sessions will expire. New messages use the new key. Keep the old key for at least the longest remaining link lifetime, up to 24 hours after the last old-key write. Account for any backups before retiring keys.

### Upgrading an existing installation

The old Compose configuration stored the database under `app/secrets.db`. Some local runs stored it in the repository root. The new configuration uses a separate volume. **Do not start with an empty volume if you need pending links.**

1. Preserve the original Fernet key outside the checkout before updating. The previously tracked `.env` is now ignored. An old deployment that used random per-process keys cannot recover messages without those keys.
2. Stop all old writers. Make a protected SQLite backup and keep the original for rollback. For example, from the project root, use the correct old database path and a new backup filename.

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

Use Python 3.11 or later. Configure a local key as above. Run commands from the repository root.

```sh
python3 -m venv .venv
. .venv/bin/activate
python -m pip install -r requirements-dev.txt
python -m app.main
```

For runs outside Compose, run `python -m flask --app app.main cleanup --watch` in a second terminal, or schedule `python -m flask --app app.main cleanup` once per minute against the same database. This is required for unattended deletion.

```sh
python -m pytest -q tests/test_core.py tests/test_routes.py tests/test_ui.py
docker build --target test -t secret-share-test .
docker run --rm --network none secret-share-test
```

The tests use temporary databases and synthetic keys. CI also starts a disposable Compose deployment and runs `python3 tests/smoke.py` on its local port. That check creates ten test messages and races two readers for each after GET and HEAD previews. Use a fresh test deployment with default limits for this check.

## License

[MIT](LICENSE). Local icons are from Lucide Static 1.94.0, distributed with the [Lucide and Feather license notices](app/static/lucide-license.txt).
