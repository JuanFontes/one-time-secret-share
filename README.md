<div align="center">

<h1><img src="app/static/mark.svg" width="30" height="30" alt=""> One-Time Secret Share</h1>

<p><strong>One link. One reveal.</strong></p>

<p>Share a short message through a link that expires after the first reveal or when its timer runs out.<br>
Opening the link shows a confirmation screen. The message stays hidden until you choose <strong>Reveal secret</strong>.</p>

<p>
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
  <a href="#quick-start">🚀 Quick start</a> ·
  <a href="#try-it-in-two-tabs">🔗 Try it</a> ·
  <a href="#tech-stack">🧰 Tech stack</a> ·
  <a href="#privacy-and-limits">🔒 Privacy</a> ·
  <a href="docs/guide.md">📖 Developer guide</a>
</p>

<img src="docs/images/share-a-secret.jpg" width="680" alt="Share a secret form with a message field, a 10-minute expiration and the Create link button">

</div>

## Quick start

Use **Docker Compose v2**, **Python 3.11+** and a shell such as Bash or Zsh.
If you already have a checkout with a valid key, [start the app](#start-the-app).
Prefer to run Flask directly? Follow the [Python development guide](docs/guide.md#development-and-verification).

### First-time setup

Clone the repository. If you have pending links from an older version, [read the upgrade guide](docs/guide.md#upgrading-an-existing-installation) first.

```sh
git clone https://github.com/JuanFontes/one-time-secret-share.git
cd one-time-secret-share
```

Generate an encryption key **once**. This creates a private `.env` file and refuses to overwrite an existing one.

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

Keep the key private and reuse it across restarts. Without it, pending messages become unreadable.

### Start the app

```sh
docker compose up --build --detach --wait
```

Open **[localhost:5000](http://localhost:5000)**. Compose starts the web app and a cleanup service.
Run `docker compose down` to stop both. The database stays in a named volume. Removing that volume deletes unopened messages.

<details>
<summary>Port 5000 is busy, or the link only works on my computer</summary>

- **Port in use** — Add `PORT=5050` to `.env`, run the startup command again and open [localhost:5050](http://localhost:5050).
- **Another device** — The default setup listens on `127.0.0.1`. A link to `localhost` points to the device opening it. See [optional HTTPS access](docs/guide.md#optional-https-access) before sharing across devices.

</details>

## Try it in two tabs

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
