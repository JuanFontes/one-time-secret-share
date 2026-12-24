<div align="center">

<h1><img src="app/static/mark.svg" width="30" height="30" alt=""> One-Time Secret Share</h1>

<p><strong>One link. One reveal.</strong></p>

<p>Share a short message through a link that expires after the first reveal or when its timer runs out.<br>
Opening the link shows a confirmation screen. The message stays hidden until you choose <strong>Reveal secret</strong>.</p>

<p>
  <a href="https://github.com/JuanFontes/one-time-secret-share/releases"><img src="https://img.shields.io/badge/Version-2.0.2-006657?style=for-the-badge" alt="Version 2.0.2"></a>
  <a href="Cargo.toml"><img src="https://img.shields.io/badge/Rust-Axum-B74928?style=for-the-badge&amp;logo=rust&amp;logoColor=white" alt="Rust and Axum"></a>
  <a href="src/store.rs"><img src="https://img.shields.io/badge/SQLite-003B57?style=for-the-badge&amp;logo=sqlite&amp;logoColor=white" alt="SQLite"></a>
  <a href="https://hub.docker.com/r/juanfontes/one-time-secret-share"><img src="https://img.shields.io/badge/Docker-Hub-1769C2?style=for-the-badge&amp;logo=docker&amp;logoColor=white" alt="Docker Hub"></a>
</p>

<p>
  <a href="https://github.com/JuanFontes/one-time-secret-share/actions/workflows/ci.yml?query=branch%3Amain"><img src="https://img.shields.io/github/actions/workflow/status/JuanFontes/one-time-secret-share/ci.yml?branch=main&amp;style=flat-square&amp;label=CI&amp;logo=githubactions&amp;logoColor=white" alt="CI on main"></a>
  <a href="#privacy-and-limits"><img src="https://img.shields.io/badge/Encryption_at_rest-Fernet-006657?style=flat-square" alt="Fernet encryption at rest"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-006657?style=flat-square" alt="MIT license"></a>
</p>

<p>
  <a href="#quick-start">🚀 Run with Docker</a> ·
  <a href="#homebrew">🍺 Homebrew</a> ·
  <a href="#run-from-the-terminal">💻 Terminal</a> ·
  <a href="https://juanfontes.github.io/one-time-secret-share/">🌐 Website</a> ·
  <a href="#try-it-in-two-tabs">🔗 Try it</a> ·
  <a href="#tech-stack">🧰 Tech stack</a> ·
  <a href="#privacy-and-limits">🔒 Privacy</a> ·
  <a href="docs/guide.md">📖 Developer guide</a>
</p>

</div>

## Quick start

**Run the [Docker Hub image](https://hub.docker.com/r/juanfontes/one-time-secret-share) in one command.** Start Docker Desktop or Docker Engine. In Bash, Zsh or WSL, run the following command once. Docker downloads the Linux image for AMD64 or ARM64 and starts the server in the background.

```sh
docker run -d --name secret-share \
  -p 127.0.0.1:5050:5050 \
  -v secret-share-data:/data \
  --read-only --cap-drop=ALL \
  --security-opt=no-new-privileges \
  juanfontes/one-time-secret-share:2.0.2
```

Open **[http://127.0.0.1:5050](http://127.0.0.1:5050)** on this computer and [try a link in two tabs](#try-it-in-two-tabs). To share across devices, [set up HTTPS](docs/guide.md#optional-https-access).

| I want to… | Command |
| --- | --- |
| Check the server | `docker exec secret-share secret-share check` |
| Stop it | `docker stop secret-share` |
| Start it again | `docker start secret-share` |
| Read recent logs | `docker logs --tail 50 secret-share` |

The `secret-share-data` volume keeps your database and encryption key. Reuse it when [upgrading or changing ports](docs/guide.md#docker-hub). The example pins version `2.0.2`. The `latest` tag follows the newest release.

**Already using Compose?** Keep using [your existing volume](#build-with-docker-compose). The command above starts with a separate volume.

**Prefer a single executable?** [Install with Homebrew](#homebrew) or [run a downloaded or locally built executable](#run-from-the-terminal). The web interface is included. Choose one method per port.

## Build with Docker Compose

To build from source, install Git and the Docker Compose plugin. Run these commands in Bash, Zsh or WSL.

```sh
git clone https://github.com/JuanFontes/one-time-secret-share.git
cd one-time-secret-share
./start.sh
```

The [startup script](start.sh) builds the Rust server and waits for [127.0.0.1:5050](http://127.0.0.1:5050) to be ready. On first start, the server generates an encryption key in the same Docker volume as the database. No `.env` file is required.

**Coming from v1?** The Python version lives on [`legacy/v1`](https://github.com/JuanFontes/one-time-secret-share/tree/legacy/v1) and at [`v1.0.0`](https://github.com/JuanFontes/one-time-secret-share/tree/v1.0.0). Version 2.0 starts with a separate volume. [Plan the switch](docs/guide.md#upgrading-an-existing-installation) if you have pending links.

| I want to… | Command |
| --- | --- |
| Start or rebuild the app | `./start.sh` |
| Start directly with Compose | `docker compose up --build --detach --wait` |
| Check the web service | `docker compose ps` |
| Read recent logs | `docker compose logs --tail 50 web` |
| Stop and keep my messages | `docker compose down` |

> [!TIP]
> **Port 5050 busy?** Run `PORT=5051 ./start.sh` and open [127.0.0.1:5051](http://127.0.0.1:5051).

## Homebrew

On **macOS with Apple silicon** or **Linux ARM64 and x86_64**, install once with [Homebrew](https://brew.sh/). It adds [JuanFontes/tap](https://github.com/JuanFontes/homebrew-tap#one-time-secret-share) automatically.

```sh
brew install juanfontes/tap/secret-share
```

**Start the server** from any directory. Use the same command each time to reuse your database and key.

```sh
secret-share serve --port 5050 --data-dir "$HOME/.secret-share"
```

Keep the terminal open and visit **[127.0.0.1:5050](http://127.0.0.1:5050)**. Check the service from a second terminal with `secret-share check --port 5050`. Press **Ctrl+C** in the first terminal to stop.

Use `brew upgrade secret-share` to update or `brew uninstall secret-share` to remove the executable. Both commands leave your data directory in place. See [configuration and HTTPS](docs/guide.md#configuration) to change the port or share across devices.

## Run from the terminal

**From a release.** [Download and verify the archive](docs/guide.md#download-a-release), extract it and open a terminal in the extracted folder. Use this command on macOS or Linux.

```sh
./secret-share serve --port 5050
```

On Windows, use PowerShell.

```powershell
.\secret-share.exe serve --port 5050
```

**From source.** With [Rust and a C compiler](docs/guide.md#build-from-source) installed, run `cargo build --release --locked` once from the repository root. Start the server from the same folder.

```sh
./target/release/secret-share serve --port 5050
```

1. **Open** [http://127.0.0.1:5050](http://127.0.0.1:5050) on this computer. Keep the terminal open.
2. **Check** from a second terminal in the same folder. Replace `serve` with `check`, for example `./target/release/secret-share check --port 5050`. A successful check exits silently.
3. **Stop** with **Ctrl+C**. Restart from the same folder to reuse the database and key in `.secret-share/`. This folder is separate from the Docker volume. To start from different folders, [set a fixed data directory](docs/guide.md#check-and-restart-the-server).

## Try it in two tabs

<p align="center"><img src="docs/images/share-a-secret.jpg" width="680" alt="Share a secret form with a message field, a 10-minute expiration and the Create link button"></p>

1. **Create.** In the first tab, type `Meet at gate 4`. Keep the default **10 minutes** or choose **1 minute**, **1 hour** or **1 day**. Select **Create link**.
2. **Preview.** Select **Copy link** and paste it into a second tab. Refresh the confirmation page. The message is still available.
3. **Reveal.** Select **Reveal secret**. Copy the text before leaving the page. The server has already deleted its copy from the database.
4. **Check.** Open the original link again and select **Reveal secret**. This time you’ll see **Link unavailable**.

**Changed your mind?** While a link is unused, choose **Revoke link** → **Confirm revocation** on the sender’s **Link ready** page. Keep that tab open if you might need it. Closing it leaves the link active.

## Tech stack

| Technology | What it does here |
| --- | --- |
| [Rust, Axum and Tokio](src/main.rs) | Serve [HTTP requests](src/web.rs) and clean up expired records in one process. |
| [MiniJinja](src/views.rs) | Renders [HTML templates](app/templates/) on the server. The executable embeds the templates and [static assets](app/static/). |
| [SQLite and SQLx](src/store.rs) | Store encrypted messages and token hashes. If two readers try at once, a write transaction lets only one retrieve the message. |
| [Fernet](src/config.rs) | Encrypts messages before storage and supports [key rotation](docs/guide.md#key-rotation). |
| [HMAC-SHA256](src/auth.rs) | Signs time-limited forms tied to the browser session and the requested action. |
| [Docker Compose](docker-compose.yml) | Builds the [image](Dockerfile) and runs one service with persistent storage. |

## Privacy and limits

> [!IMPORTANT]
> **Anyone with the link can reveal the message.** Share it through a trusted channel.
> The server sees the plaintext during creation and retrieval. Anyone with the default data volume has both the database and the key needed to decrypt stored messages.

| Question | What to expect |
| --- | --- |
| Can a chat preview use my link? | Ordinary `GET` and `HEAD` requests leave it intact. A client that submits the reveal form can consume it. |
| How much text fits? | Up to **16,384 UTF-8 bytes**. The app normalizes line endings to LF, preserves surrounding whitespace and rejects blank messages and null characters. |
| What if the connection drops? | A decryption or commit failure rolls back deletion. If the connection drops after the commit, you may need a new link even if you never saw the text. |
| When does expired data disappear? | Expiration blocks retrieval immediately. The server checks once a minute and deletes expired rows in batches. Downtime, database contention and backups can extend retention. |
| What stays on my device? | Responses use `no-store`. The script clears sensitive fields on exit and replaces result and reveal history entries. Copies can remain in clipboards, screenshots, extensions and backups. |
| Do I need JavaScript? | Cookies are required for signed forms. With JavaScript off, you can still create, reveal and revoke links. Copy text manually. The extra browser history protections require JavaScript. |

Used, revoked, expired and unknown links all show the same message on a reveal attempt. Database deletion cannot guarantee forensic erasure.

## Documentation

[Environment variables and limits](docs/guide.md#configuration) · [Key rotation](docs/guide.md#key-rotation) · [Upgrades](docs/guide.md#upgrading-an-existing-installation) · [Development](docs/guide.md#development-and-verification) · [Tests](docs/guide.md#verification)

## License

[MIT](LICENSE). The bundled icons come from Lucide Static 1.94.0. See the [Lucide and Feather license notices](app/static/lucide-license.txt).
