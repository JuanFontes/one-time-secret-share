# Configuration and development

[Docker quick start](../README.md#quick-start) · [Standalone executable](#run-without-docker) · [Configuration](#configuration) · [HTTPS](#optional-https-access) · [Key rotation](#key-rotation) · [Upgrades](#upgrading-an-existing-installation) · [Development](#development-and-verification)

## Run with Docker

### Docker Hub

Use the [quick start](../README.md#quick-start) to run the [prebuilt image](https://hub.docker.com/r/juanfontes/one-time-secret-share) on Linux AMD64 or ARM64. Docker Desktop also runs these Linux images. The container runs as UID 10001 with a read-only root filesystem. Its writable volume `secret-share-data` mounts at `/data` and contains both the database and encryption key. Protect this volume and its backups.

- **Check readiness.** Run `docker exec secret-share secret-share check`. Success is silent. If it fails, inspect `docker logs --tail 50 secret-share`.
- **Restart.** Run `docker stop secret-share` and then `docker start secret-share`. The container keeps its original image and settings.
- **Change ports.** In the quick start, replace `-p 127.0.0.1:5050:5050` with `-e PORT=5051 -p 127.0.0.1:5051:5051`. Open [127.0.0.1:5051](http://127.0.0.1:5051). Keep the host and container ports equal for local links.
- **Upgrade.** Pull the desired tag first, for example `docker pull juanfontes/one-time-secret-share:2.3.2`. Confirm the current container uses the named volume with `docker inspect secret-share --format '{{json .Mounts}}'`. Stop it, remove only the stopped container with `docker rm secret-share` and repeat the quick start with the new tag, the same volume and any custom options. Pulling an image alone leaves the running version unchanged.

### Docker Compose

Choose one setup per port. For an existing service, [check the project and volume](#updating-v2) before changing files.

**Published image.** Save [compose.yaml for v2.3.2](https://raw.githubusercontent.com/JuanFontes/one-time-secret-share/v2.3.2/compose.yaml) in an empty folder and run this command there. The file uses `juanfontes/one-time-secret-share:2.3.2` and needs no source checkout.

```sh
docker compose up -d --wait
```

**Source build.** From the [repository root](../README.md#build-with-docker-compose), Compose automatically combines [compose.yaml](../compose.yaml) and [compose.override.yaml](../compose.override.yaml). The override keeps the default project name `secret-share-v2` and builds a local image tagged `<project>-web:local`. The published image tag stays intact.

```sh
docker compose up -d --build --wait --wait-timeout 90
```

The [`./start.sh` script](../start.sh) remains available for compatibility. If you [specify files](https://docs.docker.com/compose/how-tos/multiple-compose-files/merge/) with `-f` or `COMPOSE_FILE`, Compose skips automatic discovery. For a source build, include **both** files in order.

```sh
docker compose -f compose.yaml -f compose.override.yaml up -d --build --wait --wait-timeout 90
```

For [`COMPOSE_FILE`](https://docs.docker.com/compose/how-tos/environment-variables/envvars/#compose_file), use `compose.yaml:compose.override.yaml` on macOS and Linux or `compose.yaml;compose.override.yaml` on Windows. Selecting only `compose.yaml` runs the published image and can change the project and volume.

Open [127.0.0.1:5050](http://127.0.0.1:5050). Both setups run one service, `web`, as UID 10001. The Rust server handles requests and removes expired records once a minute in batches of up to 256. An expired message is unavailable even if cleanup has yet to run.

| Setup | Default project | Volume mounted at `/data` |
| --- | --- | --- |
| Docker quick start | None | `secret-share-data` |
| Compose download | Folder name | `<project>_state` |
| Repository clone | `secret-share-v2` | `secret-share-v2_state` |

The volume holds both `secrets.db` and the generated `secret.key`. Anyone who can read that volume can decrypt pending messages. Protect backups just as carefully. Only restore database files and SQLite journals from a trusted source.

- `docker compose ps` shows the health status. Check `docker compose logs --tail 50 web` for startup or cleanup errors.
- `docker compose down` stops the service and preserves the volume. Adding `--volumes` deletes the database and the key.
- Reuse the same project name on restart. Changing it selects a different volume.

## Run without Docker

On macOS with Apple silicon or Linux ARM64 and x86_64, follow the [Homebrew instructions](../README.md#homebrew). The [tap formula](https://github.com/JuanFontes/homebrew-tap/blob/main/Formula/secret-share.rb) installs the standalone executable. Run `secret-share --version` to check the installed version. The example uses `$HOME/.secret-share` so the same database and key are available from any working directory.

### Download a release

Download the archive for your operating system and processor from [Releases](https://github.com/JuanFontes/one-time-secret-share/releases/latest). Compare its SHA-256 digest with the entry in `SHA256SUMS`. Use `shasum -a 256` on macOS, `sha256sum` on Linux or `Get-FileHash` in PowerShell.

Extract the archive and open a terminal in the extracted directory. Start the server with `./secret-share serve --port 5050` on macOS or Linux, or `.\secret-share.exe serve --port 5050` in Windows PowerShell.

### Build from source

To build from source, use a current stable Rust toolchain and a C compiler for bundled SQLite. From the repository root, run the following commands.

```sh
cargo build --release --locked
./target/release/secret-share serve --port 5050
```

After the first build, only repeat the second command to start the same version. The executable includes the templates, CSS, JavaScript and icons. You can run it outside the checkout.

### Check and restart the server

Keep the server terminal open and visit [127.0.0.1:5050](http://127.0.0.1:5050). In a second terminal, use the same executable with `check` in place of `serve`. For a local build, run `./target/release/secret-share check --port 5050` from the repository root. Success produces no output and exits with status 0.

Press **Ctrl+C** in the server terminal to stop. To restart, repeat the same `serve` command from the same directory. Running the executable without a subcommand also starts the server.

The default data directory is `.secret-share` under the **working directory**. Use a fixed absolute `--data-dir` when moving or updating the executable. On Unix, keep the directory private (0700) and its key file private (0600). On Windows, choose a location in your private user profile and restrict access with Windows file permissions. The server refuses to generate a new key alongside an existing database. If the key is missing, restore the original key.

To try another port, start the server on [127.0.0.1:5051](http://127.0.0.1:5051) in one terminal and check it from another. Stop any server using this data directory first.

```sh
./target/release/secret-share serve --port 5051 --data-dir "$PWD/.secret-share"
```

```sh
./target/release/secret-share check --port 5051
```

Use the same executable, port and origin as the running server for `check`. It sends a local `GET /healthz` and verifies the response status, the `X-Secret-Share-Health` header and the body. Older servers through v2.0.2 do not send this header. Use their matching `check` command until you upgrade.

The server opens the database in read-only mode and checks the columns it needs in `secrets`, `submissions` and `rate_limits` without reading any rows. A successful check does not test write access or the public proxy.

### Diagnose an installation

Run `doctor` from a second terminal with the same port, data directory, origin and key settings as the server. Use the example that matches your installation.

```sh
# Docker quick start
docker exec secret-share secret-share doctor

# Compose
docker compose exec web secret-share doctor

# Homebrew with a fixed data directory
secret-share doctor --port 5050 --data-dir "$HOME/.secret-share"

# Standalone executable started from this folder
./secret-share doctor
```

The command checks readiness at 127.0.0.1 and separately inspects the selected directory, SQLite schema and key configuration. It does not create storage, read messages or print keys and URLs. The checks cannot confirm which directory the running process uses. If the server is down, the other checks still run.

- **OK** means the check passed. The command does not test writes, decryption, the external proxy or TLS.
- **WARN** flags a limitation. Local mode is expected for the quick start. A pending SQLite journal can prevent schema verification. On Windows, check directory permissions manually.
- **FAIL** identifies a problem to fix. The command exits with `1` on failure, `2` for invalid command arguments and `0` when there are only successes or warnings.

Keep using `check` for silent readiness probes.

## Configuration

Both Compose setups read the four settings below from the shell or an optional [`.env` file](../.env.example) next to `compose.yaml`. Shell values take precedence. For example, put `PORT=5051` in `.env` and repeat your [Compose startup command](#docker-compose) to use [127.0.0.1:5051](http://127.0.0.1:5051). The standalone executable reads environment variables and command-line options directly. It does not load `.env`.

| Variable | Standalone option | Default | Effect |
| --- | --- | --- | --- |
| `PORT` | `--port` | `5050` | HTTP port. Compose uses the same port inside the container and on the host, bound to 127.0.0.1 only. |
| `PUBLIC_ORIGIN` | `--origin` | Local only | Canonical HTTPS address for generated links and host validation. |
| `CREATIONS_PER_MINUTE` | `--creations-per-minute` | `20` | Creation attempts per peer IP with a valid form signature, including invalid input. |
| `GLOBAL_CREATIONS_PER_MINUTE` | `--global-creations-per-minute` | `120` | Creation attempts across all peers that pass input validation. |

The standalone server also accepts `--bind` (default `127.0.0.1`) and `--data-dir` (environment variable `SECRET_SHARE_DATA_DIR`, default `.secret-share`). Run `./target/release/secret-share --help` to see all options.

The server limits signed reveal attempts to 60 per peer IP per minute. Clients sharing an address share a limit. Creation and reveal forms expire after 30 minutes.

With JavaScript, submitting a draft after 29 minutes first requests a fresh editor from the same origin. This request contains no draft text. If the request fails, keep the tab open and try again. The text and expiration choice stay in the page. Reloading or closing the page clears the draft. Without JavaScript, start with a fresh form if you have left the tab open for 30 minutes.

### Language and theme

The menu next to the theme shows **Language** in English or **Idioma** in Portuguese and Spanish when it follows your browser. The server uses the first supported language by preference, with English as the fallback. Portuguese variants use Brazilian Portuguese. Spanish variants use Spanish. Each person opens the same URL in their own language.

With JavaScript, choose **Português (Brasil)**, **Español** or **English** at any point. Only the interface changes. Your draft, one-time link, original deadline and secret text stay intact. Changing languages does not reload the page or submit a form.

Choose **Dark** for a black background and charcoal cards or **Light** for a bright page. **System** follows your device, including changes while the page is open. The app saves only language and theme preferences in local storage. When storage is blocked, a choice lasts for the current page.

Without JavaScript, the menus stay hidden. The app follows the browser language and system theme. Deadlines use UTC instead of the browser’s time zone.

### Expiration and revocation

The preview form is valid for 30 minutes. If you leave it open longer or your browser session changes, enable cookies and choose **Refresh preview**. This reloads the confirmation screen without revealing the message or extending the deadline. Choose **Reveal secret** when ready. This also works without JavaScript.

The recipient sees the same deadline as the sender before choosing **Reveal secret**. Opening a pending link reads only its expiration time. Anyone with the URL can tell that the link was pending when the preview loaded.

Opening a used, expired, revoked or unknown link goes straight to **Link unavailable** (HTTP 404). The response gives no reason and contains no reveal form. A temporary storage failure returns HTTP 503 so the recipient can retry.

The countdown uses the time remaining on the server. It can lag after device sleep. The page does not poll for a reveal or revocation in another tab. The server decides whether the link is still available when you choose **Reveal secret**. Without JavaScript, both pages show the deadline in UTC.

Keep the **Link ready** tab open if you might need to revoke a link. Choose **Revoke link** and **Confirm revocation** to cancel an unused link. If the server shows **Revocation not confirmed**, the link may still work. Keep the tab open, wait a few seconds and choose **Retry revocation**. This reuses the original signed form in the same browser. It does not extend the deadline. Closing the tab loses the retry option.

## Optional HTTPS access

**Local mode** means a one-time link works only on the device running the server. The sender sees this notice before creating or copying a link that points to localhost or a loopback IP address, even over HTTPS.

To share across devices, put a TLS reverse proxy in front of the private HTTP service. Set the public origin before creating links. For Compose, add this line to `.env` and repeat your [startup command](#docker-compose).

```dotenv
PUBLIC_ORIGIN=https://share.example.com
```

Replace the example with your canonical HTTPS origin, including a nonstandard port if needed. Omit paths, credentials, queries and fragments. This setting alone creates no public endpoint.

1. Forward the original `Host` header, including any nonstandard port. In this mode the server accepts only the configured host, sets secure cookies and sends HSTS for one year. Open the app through the HTTPS address.
2. Keep link paths, referrers, cookies and form bodies out of proxy logs, traces and analytics. Anyone with an active link can reveal the message.
3. Apply per-client limits at the proxy. The server uses the direct peer IP and ignores forwarded IP headers, so requests from the same proxy share one limit. Allow encoded form bodies up to 100,352 bytes.
4. Keep SQLite on a local filesystem with reliable locking. Monitor disk space, health checks, cleanup errors and HTTP 429 or 503 responses.

### Open a link on a phone

On a reachable HTTPS installation, **Share link** opens the system share sheet in supported browsers with JavaScript. Choose a trusted recipient. The app passes only the one-time URL to the share sheet. Canceling leaves the clipboard untouched. If sharing is unavailable, choose **Copy link** or select the URL manually. Local mode keeps native sharing and QR codes hidden.

On **Link ready**, choose **Show QR code** and scan it with a device that can reach your HTTPS address. Scanning opens the preview. The recipient must still choose **Reveal secret**. Choose **Hide QR code** when done. Hiding the code leaves the link active.

The server generates the QR image locally using only the one-time URL. Treat the image like the link itself. The control requires JavaScript and stays hidden in local mode. The countdown removes the image with the link when time runs out. Use **Copy link** or select the URL manually if scanning is unavailable.

## Key rotation

By default the server generates and reuses a Fernet key. The supplied Compose configuration does not forward `SECRET_KEY` or `PREVIOUS_SECRET_KEYS` from the host or `.env`.

For a standalone server using externally managed keys, `SECRET_KEY` takes precedence over `secret.key` and leaves the file unchanged. Supply the same key on every start. Use a URL-safe base64 encoding of 32 random bytes. Never commit keys, databases or backups.

To rotate an externally managed key, stop writes, add the old key to the comma-separated `PREVIOUS_SECRET_KEYS` and set a new `SECRET_KEY` before restarting. New links use the new key. Existing sessions and signed forms become invalid, including sender revocation forms. Recipients can reopen active links. Keep the old key for at least the longest remaining link lifetime, up to 24 hours after the last write with that key. Account for backups before retiring old keys.

## Upgrading an existing installation

### Updating v2

**Homebrew.** Stop the running server with Ctrl+C. Run the commands below if you used the [Homebrew quick start](../README.md#homebrew). If you set a different data directory, port or public origin, reuse those settings when you restart.

```sh
brew update
brew upgrade secret-share
secret-share --version
secret-share serve --port 5050 --data-dir "$HOME/.secret-share"
```

In a second terminal, run `secret-share check --port 5050` to confirm the server is ready.

**Docker and standalone downloads.**

Stop the old server, keep the same data directory or Docker volume, and start the new version with the same address and key. For Docker, follow the [container upgrade steps](#docker-hub). For a standalone install, replace the executable and reuse your original `--data-dir`. Check the server and try a disposable link before sharing new messages.

**Docker Compose.** Before upgrading, run `docker compose ls` to identify the running project. Check the volume mounted at `/data` with `docker inspect "$(docker compose ps -q web)" --format '{{json .Mounts}}'` from the original folder. Keep the same project name, including any custom `-p` or `COMPOSE_PROJECT_NAME` setting, and preserve your configuration.

- **Earlier Docker Hub example or single-file download.** Keep the same folder and `state` volume. Update the image tag in place or merge your changes into the [new file](#docker-compose). Review any existing shell or `.env` values before starting. Run `docker compose pull` and then `docker compose up -d --wait`.
- **Earlier repository clone.** Update the checkout in place. The [two Compose files](#docker-compose) replace `docker-compose.yml` and reuse `secret-share-v2_state` by default. Update any scripts that specify the old filename. Run `docker compose up -d --build --wait --wait-timeout 90`.

**Switching from `docker run` to Compose.** To reuse `secret-share-data`, stop the original container and declare the [existing volume](https://docs.docker.com/reference/compose-file/volumes/#external) in `compose.yaml`. Set `name: secret-share-data` and `external: true` under the top-level `volumes.state` entry. Start Compose and check the new container's mounts before creating links. Never run two servers against the same volume.

### Moving from v1 to v2

The Python version is preserved on [`legacy/v1`](https://github.com/JuanFontes/one-time-secret-share/tree/legacy/v1) and at [`v1.0.0`](https://github.com/JuanFontes/one-time-secret-share/tree/v1.0.0). Version 2.0 uses a separate Docker project and volume. It does not import v1 messages or reuse the v1 key automatically.

1. Keep the v1 deployment, volume and key intact. Stop creating v1 links and leave the original address available until outstanding links are used, revoked or expired. Allow up to 24 hours after the last creation.
2. Start v2 in a separate checkout with its own volume. Test a disposable message using the [two-tab walkthrough](../README.md#try-it-in-two-tabs).
3. Once no v1 links remain, stop v1. Configure the [public origin](#optional-https-access) if needed, direct traffic to v2 and verify the final address before sharing new links.

Cookies and signed forms from v1 do not transfer to v2. **Never serve two writable copies of the same database.** A link could be redeemed once in each copy. Restoring an older backup can also make consumed or revoked links available again.

## Development and verification

Run commands from the repository root. Rebuild after changing [templates](../app/templates/) or [assets](../app/static/) because the executable embeds them. Use `cargo run --locked` to build and start a development instance.

### Verification

Run `python3 tests/compose.py` with Python 3.11 or later and the Docker Compose plugin to [check both Compose setups](../tests/compose.py). The test checks the image, volume, port and environment settings in temporary folders. It runs without a Docker daemon.

Choose checks that cover your changes. [CI](../.github/workflows/ci.yml) runs Rust checks and exercises the server over HTTP.

```sh
cargo fmt --check
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked
```

The [HTTP tests](../tests/http.test.mjs) need Node.js 24 and a debug build. They use temporary databases and ephemeral loopback ports. The proxy test sends the configured HTTPS host to the local HTTP server and checks canonical links, secure cookies, HSTS and host rejection. It does not terminate TLS or test certificates.

```sh
cargo build --locked
node --test tests/http.test.mjs
```

### Upgrade checks

The Linux x86_64 job verifies the SHA-256 digest of the v2.3.1 release before running it. The [upgrade test](../tests/upgrade.test.mjs) creates disposable links, stops the released server and starts the candidate on the same temporary data. It checks that pending links work once, used and revoked links stay unavailable, signed forms still work and duplicate submissions stay blocked.

To repeat the check locally, [download and verify](#download-a-release) the release for your platform. Use the extracted executable and a fresh candidate build.

```sh
cargo build --locked
PREVIOUS_SECRET_SHARE_BINARY=/path/to/v2.3.1/secret-share \
  SECRET_SHARE_BINARY=target/debug/secret-share node --test tests/upgrade.test.mjs
```

### Preparing a release

Download the `release-packages` artifact from a successful [CI run on the intended main commit](https://github.com/JuanFontes/one-time-secret-share/actions/workflows/ci.yml?query=branch%3Amain) within seven days. Check the version in `Cargo.toml` and verify the extracted archives with `sha256sum -c SHA256SUMS` on Linux or `shasum -a 256 -c SHA256SUMS` on macOS.

CI packages the tested executables for Linux ARM64, Linux x86_64 and macOS ARM64 as `.tar.gz` files and Windows x86_64 as a `.zip` file. Each archive includes the project, Lucide and QR encoder licenses. CI does not publish a GitHub release, update Homebrew or push a Docker image.

To reproduce the packaging locally, extract the four platform artifacts into separate folders under `binaries/` named `linux-arm64`, `linux-x86_64`, `macos-arm64` and `windows-x86_64`. Run these commands with Python 3.11 or later and a new output directory.

```sh
python3 scripts/package.py binaries dist
python3 tests/package.py binaries dist
```

After publishing a new version, update the upgrade check in [ci.yml](../.github/workflows/ci.yml) with the release URL and trusted SHA-256 digest for Linux x86_64. Update the version in the local example above.

### Dependency audit

The [Rust dependency audit](../.github/workflows/audit.yml) scans `Cargo.lock` against [RustSec](https://rustsec.org/) on dependency changes and every Monday. Run it manually from Actions or use the same tool locally.

```sh
cargo install cargo-audit --version 0.23.0 --locked
cargo audit
```

Review the dependency path with `cargo tree -i <crate>`. For a transitive dependency, check which versions its parent accepts. Commit the updated lockfile and rerun the affected tests and audit.

The [weekly dependency configuration](../.github/dependabot.yml) groups routine updates for `hmac` and `sha2` because they share traits from `digest`. Check both versions together and run `cargo test --locked auth::` to confirm that existing signed sessions and forms still work. Security updates remain independent.

### Browser checks

Use Node.js 24, Google Chrome and a disposable Compose project. Reserve the name `secret-share-check` and port 51986 for these tests. Use the default rate limits. The final command deletes the test volume.

```sh
npm ci --prefix tests/browser --ignore-scripts
cargo build --locked
node --test --test-timeout=30000 tests/browser/{language,qr,revoke,share,theme}.test.js
PORT=51986 PUBLIC_ORIGIN= docker compose -p secret-share-check up -d --build --wait --wait-timeout 90
PORT=51986 node tests/smoke.mjs
PORT=51986 npm --prefix tests/browser run test:app
PORT=51986 docker compose -p secret-share-check down --volumes
```

The [revocation tests](../tests/browser/revoke.test.js) run the local executable with a disposable database. They exercise immediate revocation and a retry after SQLite contention, with and without JavaScript.

The [QR test](../tests/browser/qr.test.js) decodes a mobile screenshot, compares it with the issued link and checks that the countdown removes the code.

The [language tests](../tests/browser/language.test.js) cover switching during creation and after a reveal, translated errors, cross-language delivery and forms without JavaScript. The [theme tests](../tests/browser/theme.test.js) check system changes and blocked storage. The [sharing tests](../tests/browser/share.test.js) simulate the Web Share API to verify the payload, cancellation and copy fallback.

The [smoke test](../tests/smoke.mjs) races two readers for each of ten messages after GET and HEAD previews. Each pair must produce exactly one successful reveal. The [browser tests](../tests/browser/app.test.js) cover small screens, draft recovery, duplicate submissions, clock changes during the countdown, deadlines without JavaScript, clipboard denial, browser history and one-time access. They include automated accessibility checks. Also review keyboard and screen reader behavior manually.

## Project website

The [project page](https://juanfontes.github.io/one-time-secret-share/) uses a fictional locker code. It has no message field or application backend. Only files under [website](../website/) go into the Pages artifact.

With Node.js 24 and Google Chrome installed, run the site checks from the repository root. The test starts a temporary local web server on port 51988.

```sh
npm ci --prefix tests/browser --ignore-scripts
node --test tests/browser/pages.test.js
```

The [Pages workflow](../.github/workflows/pages.yml) checks layouts from 320 to 1440 pixels, accessibility, screenshots, the interactive example and the Docker instructions. Pull requests run checks only. Successful runs on `main` can publish the site. Use only fictional messages in screenshots. Exclude active links, keys and real data.

The website serves [Inter](../website/fonts/inter-license.txt), [JetBrains Mono](../website/fonts/jetbrains-mono-license.txt) and [Lucide icons](../website/images/lucide-license.txt) locally.
