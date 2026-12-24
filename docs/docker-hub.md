![One-Time Secret Share — One link. One reveal.](https://raw.githubusercontent.com/JuanFontes/one-time-secret-share/main/docs/images/one-reveal.svg)

[![Latest release](https://img.shields.io/github/v/release/JuanFontes/one-time-secret-share?style=flat-square&color=16735b&label=release)](https://github.com/JuanFontes/one-time-secret-share/releases/latest)
![Linux AMD64 and ARM64](https://img.shields.io/badge/Linux-AMD64%20%7C%20ARM64-23689f?style=flat-square&logo=docker&logoColor=white)
![Compressed image size](https://img.shields.io/docker/image-size/juanfontes/one-time-secret-share/2.0.2?style=flat-square&logo=docker&logoColor=white&color=1769c2)
[![Build status](https://img.shields.io/github/actions/workflow/status/JuanFontes/one-time-secret-share/ci.yml?branch=main&style=flat-square&label=CI&logo=githubactions&logoColor=white)](https://github.com/JuanFontes/one-time-secret-share/actions/workflows/ci.yml)
[![MIT license](https://img.shields.io/badge/license-MIT-45534d?style=flat-square)](https://github.com/JuanFontes/one-time-secret-share/blob/main/LICENSE)

**Keep the secret out of chat.** Share a temporary password or a locker code through a link that expires on the first reveal or when the timer runs out. You can revoke an unused link from the sender’s tab.

[Try the interactive demo](https://juanfontes.github.io/one-time-secret-share/) · [View source](https://github.com/JuanFontes/one-time-secret-share) · [Set up HTTPS](https://github.com/JuanFontes/one-time-secret-share/blob/main/docs/guide.md#optional-https-access)

## Quick start

The Rust server, web interface and SQLite database run in **one container**. With Docker running, paste this command into Bash, Zsh or WSL.

```sh
docker run -d --name secret-share \
  -p 127.0.0.1:5050:5050 \
  -v secret-share-data:/data \
  --read-only --cap-drop=ALL \
  --security-opt=no-new-privileges \
  juanfontes/one-time-secret-share:2.0.2
```

Open **[http://127.0.0.1:5050](http://127.0.0.1:5050)** on this computer. Stop with `docker stop secret-share` and restart with `docker start secret-share`.

> **Sharing with someone else?** Local links only work on this computer. Before creating links for another device, [configure HTTPS](https://github.com/JuanFontes/one-time-secret-share/blob/main/docs/guide.md#optional-https-access).

## Try it in two tabs

| 1. Create a link | 2. Reveal the message |
| --- | --- |
| ![Create a link for a fictional locker code with a ten-minute timer](https://juanfontes.github.io/one-time-secret-share/images/create-screen.jpg) | ![The recipient sees the locker code and can copy it after the reveal](https://juanfontes.github.io/one-time-secret-share/images/reveal-screen.jpg) |

1. Enter `Meet at gate 4`, choose **1 minute**, **10 minutes**, **1 hour** or **1 day**, then select **Create link**.
2. Copy the link into another tab. Refresh the confirmation screen. Ordinary link previews and page loads leave the message available.
3. Select **Reveal secret** and copy the message. Try to reveal it again. You’ll see **Link unavailable**.

## Docker Compose

For a fresh Compose setup, save this as `compose.yaml` in an empty folder. It uses the prebuilt image and keeps its own volume. If you tried the quick start, stop that container first to free port 5050.

```yaml
services:
  web:
    image: juanfontes/one-time-secret-share:2.0.2
    ports:
      - "127.0.0.1:5050:5050"
    volumes:
      - state:/data
    read_only: true
    cap_drop: [ALL]
    security_opt:
      - no-new-privileges:true
    restart: unless-stopped

volumes:
  state:
```

```sh
docker compose up -d --wait
```

## Everyday commands

| Task | Docker run | Docker Compose |
| --- | --- | --- |
| Check readiness | `docker exec secret-share secret-share check` | `docker compose exec web secret-share check` |
| View logs | `docker logs --tail 50 secret-share` | `docker compose logs --tail 50 web` |
| Stop | `docker stop secret-share` | `docker compose stop` |
| Start again | `docker start secret-share` | `docker compose start` |

A successful `check` exits silently. Docker also checks `/healthz` automatically.

## Configuration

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

Use **`2.0.2`** to pin this release or **`latest`** to follow the newest published image. Both support Linux AMD64 and ARM64, including Docker Desktop on Apple silicon.

- **Docker run** users can [replace the container](https://github.com/JuanFontes/one-time-secret-share/blob/main/docs/guide.md#docker-hub) using the new tag and the original volume.
- **Compose** users can update the tag, run `docker compose pull` and then `docker compose up -d --wait` from the same folder. Keep the volume. The `--volumes` flag on `docker compose down` deletes it.

[Release notes](https://github.com/JuanFontes/one-time-secret-share/releases) · [Developer guide](https://github.com/JuanFontes/one-time-secret-share/blob/main/docs/guide.md) · [Report an issue](https://github.com/JuanFontes/one-time-secret-share/issues) · [MIT license](https://github.com/JuanFontes/one-time-secret-share/blob/main/LICENSE)
