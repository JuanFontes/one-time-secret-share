![One-Time Secret Share — One link. One reveal.](https://raw.githubusercontent.com/JuanFontes/one-time-secret-share/main/docs/images/one-reveal.svg)

**Linux** `AMD64` `ARM64` `~7 MiB`

**Keep the secret out of chat.** Share a temporary password or a locker code through a link that expires on the first reveal or when the timer runs out. You can revoke an unused link from the sender’s tab.

[Try the demo](https://juanfontes.github.io/one-time-secret-share/) · [Source](https://github.com/JuanFontes/one-time-secret-share) · [HTTPS](https://github.com/JuanFontes/one-time-secret-share/blob/main/docs/guide.md#optional-https-access)

## Quick start

The Rust server, web interface and SQLite database run in **one container**. With Docker running, paste this command into Bash, Zsh or WSL.

```sh
docker run -d --name secret-share \
  -p 127.0.0.1:5050:5050 \
  -v secret-share-data:/data \
  --read-only --cap-drop=ALL \
  --security-opt=no-new-privileges \
  juanfontes/one-time-secret-share:2.3.2
```

Open **[http://127.0.0.1:5050](http://127.0.0.1:5050)** on this computer. Stop with `docker stop secret-share` and restart with `docker start secret-share`.

> **Sharing with someone else?** Local links only work on this computer. Before creating links for another device, [configure HTTPS](https://github.com/JuanFontes/one-time-secret-share/blob/main/docs/guide.md#optional-https-access).

## Try it in two tabs

| 1. Create a link | 2. Reveal the message |
| --- | --- |
| ![Create a link for a fictional locker code with a ten-minute timer](https://juanfontes.github.io/one-time-secret-share/images/create-screen.jpg) | ![The recipient sees the locker code and can copy it after the reveal](https://juanfontes.github.io/one-time-secret-share/images/reveal-screen.jpg) |

1. Enter `Meet at gate 4`, choose **1 minute**, **10 minutes**, **1 hour** or **1 day**, then select **Create link**.
2. Copy the link into another tab. Check the countdown above **Reveal secret**. Refreshing the preview leaves the message hidden and keeps the original deadline.
3. Select **Reveal secret** and copy the message. Reopen the link. You’ll see **Link unavailable** immediately, just as you would for an expired or revoked link.

The web app follows your browser and device by default. Choose **English**, **Português (Brasil)** or **Español** beside the theme menu. Select **Language** or **Idioma** to follow the browser again. Choose **Dark** for a black background or **System** to match your device. These menus require JavaScript. Switching keeps the draft, link and countdown intact.

On a reachable HTTPS installation, choose **Share link** on supported devices or **Show QR code** to scan it on another device. Both require JavaScript and share only the one-time URL. If the preview form times out, choose **Refresh preview** before revealing. Refreshing keeps the original deadline.

Keep the sender’s **Link ready** tab open to see the countdown and revoke the link before it is used. If revocation cannot be confirmed, wait a few seconds and choose **Retry revocation** in the same tab.

## Docker Compose

For a fresh install, start in an empty folder. If you tried the quick start, stop that container first to free port 5050. Compose uses a separate volume.

These commands [download compose.yaml](https://raw.githubusercontent.com/JuanFontes/one-time-secret-share/v2.3.2/compose.yaml) and start the prebuilt image. If you saved the file manually, run only the second line.

```sh
curl -fsSL -o compose.yaml https://raw.githubusercontent.com/JuanFontes/one-time-secret-share/v2.3.2/compose.yaml &&
  docker compose up -d --wait
```

Open [127.0.0.1:5050](http://127.0.0.1:5050). Compose names the volume `<project>_state` using the folder name as the default project. Keep the same project on upgrades. A [repository clone](https://github.com/JuanFontes/one-time-secret-share/blob/main/docs/guide.md#docker-compose) automatically builds a local image under the `secret-share-v2` project.

## Everyday commands

| Task | Docker run | Docker Compose |
| --- | --- | --- |
| Check readiness | `docker exec secret-share secret-share check` | `docker compose exec web secret-share check` |
| Diagnose the installation | `docker exec secret-share secret-share doctor` | `docker compose exec web secret-share doctor` |
| View logs | `docker logs --tail 50 secret-share` | `docker compose logs --tail 50 web` |
| Stop | `docker stop secret-share` | `docker compose stop` |
| Start again | `docker start secret-share` | `docker compose start` |

A successful `check` exits silently. Run it inside the container so the command matches the server version. Docker also checks `/healthz` automatically.

Run [`doctor`](https://github.com/JuanFontes/one-time-secret-share/blob/main/docs/guide.md#diagnose-an-installation) to inspect the service, volume, key configuration and origin. A local-only warning is expected for the quick start. The report omits keys and links.

## Configuration

The Compose file reads these four settings from your shell or an optional `.env` file in the same folder. For example, put `PORT=5051` in `.env` and run `docker compose up -d --wait` to use 5051 on both the host and the container.

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `5050` | HTTP port inside the container |
| `PUBLIC_ORIGIN` | Local only | HTTPS origin used to generate links and validate the host |
| `CREATIONS_PER_MINUTE` | `20` | Creation attempts per connecting IP per minute |
| `GLOBAL_CREATIONS_PER_MINUTE` | `120` | Creation attempts per minute across the server |

**Port 5050 taken?** In the quick start, replace `-p 127.0.0.1:5050:5050` with `-e PORT=5051 -p 127.0.0.1:5051:5051`. Open [127.0.0.1:5051](http://127.0.0.1:5051).

**Hosting behind a proxy?** Set `PUBLIC_ORIGIN` to your own HTTPS address, such as `https://share.example.com`. Configure TLS on the reverse proxy, preserve the original `Host` header and keep link paths out of logs. Setting the variable alone does not make the server reachable.

## Storage and privacy

- **Protect the volume.** The server runs as UID `10001`. On first start it creates `/data/secrets.db` and `/data/secret.key`. The quick start stores both in `secret-share-data`.
- **Treat the link like the secret.** Anyone with the link can reveal it first. Fernet encrypts messages at rest. The server sees plaintext during creation and retrieval. Anyone who has the database and key can decrypt pending messages.
- **Know what expires.** The server deletes the record on reveal and blocks expired links immediately. Copies can remain in backups, screenshots or clipboards. [Read the privacy limits](https://github.com/JuanFontes/one-time-secret-share#privacy-and-limits).

## Tags and upgrades

Use **`2.3.2`** to pin this release or **`latest`** to follow the newest published image. Docker selects the Linux build for your CPU, including ARM64 on Apple silicon. Each compressed image is about 7 MiB.

- **Docker run** users can [replace the container](https://github.com/JuanFontes/one-time-secret-share/blob/main/docs/guide.md#docker-hub) using the new tag and the original volume.
- **Compose download** users can update the tag, run `docker compose pull` and then `docker compose up -d --wait` from the same folder. If you used the earlier Docker Hub example, [check the project name and volume](https://github.com/JuanFontes/one-time-secret-share/blob/main/docs/guide.md#updating-v2) before replacing your file. The `--volumes` flag on `docker compose down` deletes the volume.

[Release notes](https://github.com/JuanFontes/one-time-secret-share/releases) · [Build status](https://github.com/JuanFontes/one-time-secret-share/actions/workflows/ci.yml) · [Developer guide](https://github.com/JuanFontes/one-time-secret-share/blob/main/docs/guide.md) · [Report an issue](https://github.com/JuanFontes/one-time-secret-share/issues) · [MIT license](https://github.com/JuanFontes/one-time-secret-share/blob/main/LICENSE)
