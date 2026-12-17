<div align="center">

<h1><img src="app/static/mark.svg" width="30" height="30" alt=""> One-Time Secret Share</h1>

<p><strong>One link. One reveal.</strong></p>

<p>Share a short message through a link that expires after the first reveal or when its timer runs out.<br>
Opening the link shows a confirmation screen. The message stays hidden until you choose <strong>Reveal secret</strong>.</p>

<p>
  <a href="docs/v2.md"><img src="https://img.shields.io/badge/Rust-v2_Preview-B74928?style=for-the-badge&amp;logo=rust&amp;logoColor=white" alt="Rust 2.0 preview"></a>
  <a href="Dockerfile"><img src="https://img.shields.io/badge/Python-3.11-3776AB?style=for-the-badge&amp;logo=python&amp;logoColor=white" alt="Python 3.11 in Docker"></a>
  <a href="app/main.py"><img src="https://img.shields.io/badge/Flask-3.1-006657?style=for-the-badge&amp;logo=flask&amp;logoColor=white" alt="Flask 3.1"></a>
  <a href="app/database.py"><img src="https://img.shields.io/badge/SQLite-003B57?style=for-the-badge&amp;logo=sqlite&amp;logoColor=white" alt="SQLite"></a>
  <a href="docker-compose.yml"><img src="https://img.shields.io/badge/Docker-Compose-1769C2?style=for-the-badge&amp;logo=docker&amp;logoColor=white" alt="Docker Compose"></a>
</p>

<p>
  <a href="https://github.com/JuanFontes/one-time-secret-share/actions/workflows/ci.yml?query=branch%3Amain"><img src="https://img.shields.io/github/actions/workflow/status/JuanFontes/one-time-secret-share/ci.yml?branch=main&amp;style=flat-square&amp;label=CI&amp;logo=githubactions&amp;logoColor=white" alt="CI on main"></a>
  <a href="#privacy-and-limits"><img src="https://img.shields.io/badge/Encryption_at_rest-Fernet-006657?style=flat-square" alt="Fernet encryption at rest"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-006657?style=flat-square" alt="MIT license"></a>
</p>

<p>
  <a href="#quick-start">🚀 Run with Docker</a> ·
  <a href="https://juanfontes.github.io/one-time-secret-share/">🌐 Website</a> ·
  <a href="#try-it-in-two-tabs">🔗 Try it</a> ·
  <a href="#tech-stack">🧰 Tech stack</a> ·
  <a href="#privacy-and-limits">🔒 Privacy</a> ·
  <a href="docs/guide.md">📖 Developer guide</a>
</p>

</div>

## Quick start

### Rust 2.0 preview

From a checkout of the `v2` branch, run one container with its own data volume.

```sh
docker compose -f compose.v2.yaml up --build --detach --wait
```

Open **[127.0.0.1:5050](http://127.0.0.1:5050)**. Stop with `docker compose -f compose.v2.yaml down`. To run the standalone executable, see [the Rust guide](docs/v2.md). Use sample messages during the preview. The two versions use separate databases.

### Stable Python version

**Run locally with Docker.** Start Docker Desktop or Docker Engine with the Compose plugin. You also need Git and a shell such as Bash, Zsh or WSL. Docker provides Python and SQLite.

### First-time setup

Copy this block into a terminal.

```sh
git clone https://github.com/JuanFontes/one-time-secret-share.git
cd one-time-secret-share
./start.sh
```

**Open [http://127.0.0.1:5000](http://127.0.0.1:5000)** when the terminal prints the address. You should see **Share a secret**. [Try your first link in two tabs](#try-it-in-two-tabs).

The [startup script](start.sh) generates a private `.env` key on the first run, builds the images and waits for the web and cleanup services. It reuses your key on later runs. If you have pending messages from an older version, [read the upgrade guide](docs/guide.md#upgrading-an-existing-installation) before starting.

### Start the app

Already cloned the project? Run these commands from the project directory as needed.

| I want to… | Command |
| --- | --- |
| Start or rebuild the app | `./start.sh` |
| Start with an existing key using Compose directly | `docker compose up --build --detach --wait` |
| Check both services | `docker compose ps` |
| Read recent logs | `docker compose logs --tail 50 web cleanup` |
| Stop and keep my messages | `docker compose down` |

> [!TIP]
> **Port 5000 busy?** Run `PORT=5050 ./start.sh` and open [127.0.0.1:5050](http://127.0.0.1:5050). To keep this setting, add `PORT=5050` to the generated `.env` file.

<details>
<summary>Troubleshooting and other ways to run</summary>

- **Docker is unavailable** — Start Docker and check `docker compose version`. Use a recent Compose plugin that supports `--wait` and `--wait-timeout`.
- **Missing key** — The script never overwrites an existing `.env`. Restore your original `SECRET_KEY` for pending links. On a fresh install with an empty template, move the template aside and run `./start.sh` again.
- **Keeping messages** — Protect both `.env` and the database volume. Running `docker compose down --volumes` deletes the database. Losing the key makes pending messages unreadable.
- **Another device** — Loopback links only work on this computer. Read about [HTTPS access](docs/guide.md#optional-https-access) before sharing across devices.
- **Without Docker** — See the [Python development setup](docs/guide.md#development-and-verification).

</details>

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
| [Python and Flask](app/main.py) | Handle creation, expiration choices, confirmation, retrieval and revocation. |
| [Jinja and HTML](app/templates/) | Render forms and confirmation pages on the server. The core flow works without JavaScript. |
| [CSS, JavaScript and Lucide](app/static/) | Provide responsive layouts, local icons, a byte counter, copy buttons and local expiration times. No frontend build is required. |
| [cryptography](requirements.txt) | Fernet encrypts messages before storage. MultiFernet lets older keys decrypt pending messages during rotation. |
| [SQLite](app/database.py) | Stores encrypted messages and token hashes. If two readers try at once, a write transaction ensures only one can retrieve the message. |
| [itsdangerous](app/main.py) | Signs time-limited form tokens tied to the browser session and the requested action. |
| [python-dotenv](.env.example) | Loads settings from a local `.env` when running Flask directly. |
| [Gunicorn](Dockerfile) and [Docker Compose](docker-compose.yml) | Run four web workers and a separate cleanup process against one database. |
| [pytest](tests/) and [GitHub Actions](.github/workflows/ci.yml) | Check storage, routes and templates. CI also races two readers against the same link on a running instance. |

## Privacy and limits

> [!IMPORTANT]
> **Anyone with the link can reveal the message.** Share it through a trusted channel.
> The server sees the plaintext during creation and retrieval. Anyone with both the encryption key and the database can decrypt stored messages.

| Question | What to expect |
| --- | --- |
| Can a chat preview use my link? | Ordinary `GET` and `HEAD` requests leave it intact. A client that submits the reveal form can consume it. |
| How much text fits? | Up to **16,384 UTF-8 bytes**. The app normalizes line endings to LF, preserves surrounding whitespace and rejects blank messages and null characters. |
| What if the connection drops? | A decryption or commit failure rolls back deletion. If the connection drops after the commit, you may need a new link even if you never saw the text. |
| When does expired data disappear? | Expiration blocks retrieval immediately. The cleanup service checks once a minute and deletes expired rows in batches. Downtime, database contention and backups can extend retention. |
| What stays on my device? | Responses use `no-store`. The script clears sensitive fields on exit and replaces result and reveal history entries. Copies can remain in clipboards, screenshots, extensions and backups. |
| Do I need JavaScript? | Cookies are required for signed forms. With JavaScript off, you can still create, reveal and revoke links. Copy text manually. The extra browser history protections require JavaScript. |

Used, revoked, expired and unknown links all show the same message on a reveal attempt. Database deletion cannot guarantee forensic erasure.

## Documentation

[Environment variables and limits](docs/guide.md#configuration) · [Key rotation](docs/guide.md#key-rotation) · [Upgrades](docs/guide.md#upgrading-an-existing-installation) · [Development](docs/guide.md#development-and-verification) · [Tests](docs/guide.md#verification)

## License

[MIT](LICENSE). The bundled icons come from Lucide Static 1.94.0. See the [Lucide and Feather license notices](app/static/lucide-license.txt).
