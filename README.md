<div align="center">

<h1><a href="https://juanfontes.github.io/one-time-secret-share/"><img src="docs/images/one-reveal.svg" width="100%" alt="One-Time Secret Share — One link. One reveal."></a></h1>

<p><strong>Keep the secret out of chat.</strong><br>
Send a link that expires after one reveal or when its timer runs out.<br>
Self-host the web app in one container or run a single executable.</p>

<p>
  <a href="https://hub.docker.com/r/juanfontes/one-time-secret-share"><img src="https://img.shields.io/badge/Docker_Hub-1769C2?style=flat-square&amp;logo=docker&amp;logoColor=white" alt="Docker Hub image"></a>
  <a href="#homebrew"><img src="https://img.shields.io/badge/Homebrew-FBB040?style=flat-square&amp;logo=homebrew&amp;logoColor=black" alt="Install with Homebrew"></a>
  <a href="#tech-stack"><img src="https://img.shields.io/badge/Rust-Axum-B74928?style=flat-square&amp;logo=rust&amp;logoColor=white" alt="Rust and Axum"></a>
  <a href="https://github.com/JuanFontes/one-time-secret-share/releases/latest"><img src="https://img.shields.io/github/v/release/JuanFontes/one-time-secret-share?style=flat-square&amp;label=&amp;color=16735B&amp;logo=github&amp;logoColor=white" alt="Latest release"></a>
  <a href="https://github.com/JuanFontes/one-time-secret-share/actions/workflows/ci.yml?query=branch%3Amain"><img src="https://img.shields.io/github/actions/workflow/status/JuanFontes/one-time-secret-share/ci.yml?branch=main&amp;style=flat-square&amp;label=CI" alt="CI on main"></a>
  <a href="https://hub.docker.com/r/juanfontes/one-time-secret-share/tags"><img src="https://img.shields.io/docker/image-size/juanfontes/one-time-secret-share/latest?style=flat-square&amp;label=Size&amp;color=1769C2" alt="Compressed Docker image size"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-16735B?style=flat-square" alt="MIT license"></a>
</p>

<p>
  <a href="https://juanfontes.github.io/one-time-secret-share/"><strong>Try the interactive demo</strong></a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#installation">Install</a> ·
  <a href="https://github.com/JuanFontes/one-time-secret-share/releases/latest">Downloads</a> ·
  <a href="#privacy-and-limits">Privacy</a> ·
  <a href="docs/guide.md">Guide</a>
</p>

</div>

## Quick start

With Docker running, paste this command into Bash, Zsh or WSL. It starts the [prebuilt image](https://hub.docker.com/r/juanfontes/one-time-secret-share) in the background.

```sh
docker run -d --name secret-share \
  -p 127.0.0.1:5050:5050 \
  -v secret-share-data:/data \
  --read-only --cap-drop=ALL \
  --security-opt=no-new-privileges \
  juanfontes/one-time-secret-share:2.3.2
```

Open **[127.0.0.1:5050](http://127.0.0.1:5050)** on this computer. Stop with `docker stop secret-share` and start again with `docker start secret-share`.

> [!NOTE]
> Local links work only on this computer. To send a link to someone on another device, [set up HTTPS](docs/guide.md#optional-https-access) **before** creating the link.

<details>
<summary><strong>Docker health, logs, ports and upgrades</strong></summary>

| Task | Command |
| --- | --- |
| Check readiness | `docker exec secret-share secret-share check` |
| [Diagnose the installation](docs/guide.md#diagnose-an-installation) | `docker exec secret-share secret-share doctor` |
| View logs | `docker logs --tail 50 secret-share` |
| Stop | `docker stop secret-share` |
| Start again | `docker start secret-share` |

- **Port 5050 busy?** Replace `-p 127.0.0.1:5050:5050` with `-e PORT=5051 -p 127.0.0.1:5051:5051` and open [127.0.0.1:5051](http://127.0.0.1:5051).
- **Upgrading?** Reuse the `secret-share-data` volume. It holds your database and encryption key. The example pins the image version. The `latest` tag follows the newest release. [See the upgrade steps](docs/guide.md#docker-hub).
- **Already using Compose?** Keep your existing project and volume. The quick start creates a separate volume.

</details>

## Try it in two tabs

| 1. Create a link | 2. Reveal the message |
| --- | --- |
| [![Create a link for a fictional locker code with a ten-minute timer](website/images/create-screen.jpg)](website/images/create-screen.jpg) | [![The recipient can copy the locker code after the reveal](website/images/reveal-screen.jpg)](website/images/reveal-screen.jpg) |

1. **Create.** Type `Meet at gate 4` in the first tab. Keep the default **10 minutes** and select **Create link**.
2. **Preview.** Choose **Copy link** and open it in a second tab. Check the countdown above **Reveal secret**. Refreshing keeps the original deadline and leaves the message hidden.
3. **Reveal.** Select **Reveal secret** and copy the text before leaving. Reopen the link. You’ll see **Link unavailable** immediately.

**Opening on your phone?** With [HTTPS configured](docs/guide.md#open-a-link-on-a-phone), choose **Share link** to open your device’s share sheet, or **Show QR code** to scan the link. Both need JavaScript and stay hidden in local mode. If your browser lacks native sharing, use **Copy link**.

**Changed your mind?** Keep the **Link ready** tab open and watch the countdown. Choose **Revoke link** and then **Confirm revocation**. If the server cannot confirm, wait a few seconds and choose **Retry revocation**. Closing the tab leaves an unused link active until it expires.

## Features

- **One successful reveal.** If two people submit the reveal form at the same time, only one gets the message.
- **Four expiration options.** Choose 1 minute, 10 minutes, 1 hour or 1 day. Revoke a pending link at any time.
- **Preview before revealing.** Ordinary `GET` and `HEAD` requests leave the link intact. A client that submits the reveal form can consume it.
- **Recipient countdown.** Check the [time left](docs/guide.md#expiration-and-revocation) before revealing a message. The deadline tells anyone with the URL that the link was pending when the page loaded.
- **Three languages.** Choose English, [Português (Brasil)](website/images/pt-br-dark.jpg) or [Español](website/images/es-light.jpg) next to the theme. Select **Language** or **Idioma** to follow your browser again. Switching keeps your draft and countdown intact. Each recipient chooses independently.
- **Light and dark themes.** Choose **Dark** for a black background with charcoal cards, **Light** for a bright page or **System** to follow your device. Only [language and theme preferences](docs/guide.md#language-and-theme) go into local storage.
- **Local diagnostics.** Run [`secret-share doctor`](docs/guide.md#diagnose-an-installation) with the same settings as the server to check readiness, storage, keys and link configuration.
- **Self-contained server.** The executable includes the web interface and SQLite. It generates a local encryption key on first start.

## Installation

| Method | Best for | Platforms and requirements |
| --- | --- | --- |
| [Docker Hub](#quick-start) | Run the prebuilt image | Linux AMD64 or ARM64, including Docker Desktop |
| [Homebrew](#homebrew) | Install and upgrade from the terminal | Apple silicon Macs, Linux ARM64 or x86_64 |
| [Standalone download](#run-from-the-terminal) | Run a single file without Docker | Apple silicon Macs, Windows x64, Linux ARM64 or x86_64 |
| [Cargo](#build-from-source) | Develop and test local changes | A stable Rust toolchain and a C compiler |
| [Docker Compose](#build-with-docker-compose) | Manage the service with a YAML file | Docker with the Compose plugin |

Choose one method per port. Expand a section for the commands.

<a name="homebrew"></a>
<details>
<summary><strong>Homebrew</strong> · Install once, start from any directory</summary>

[Homebrew](https://brew.sh/) adds [JuanFontes/tap](https://github.com/JuanFontes/homebrew-tap#one-time-secret-share) automatically.

```sh
brew install juanfontes/tap/secret-share
```

Run this command each time to reuse your database and key.

```sh
secret-share serve --port 5050 --data-dir "$HOME/.secret-share"
```

Keep the terminal open and visit [127.0.0.1:5050](http://127.0.0.1:5050). Check readiness with `secret-share check --port 5050` in another terminal. Press **Ctrl+C** in the first terminal to stop.

To [upgrade with Homebrew](docs/guide.md#updating-v2), stop the server, run `brew update && brew upgrade secret-share` and repeat the startup command with the same data directory. Use `brew uninstall secret-share` to remove the executable. Your data directory stays in place.

</details>

<a name="run-from-the-terminal"></a>
<details>
<summary><strong>Standalone download</strong> · macOS, Linux and Windows</summary>

[Download the archive for your platform](https://github.com/JuanFontes/one-time-secret-share/releases/latest), [verify its checksum](docs/guide.md#download-a-release) and extract it. Open a terminal in the extracted folder.

**macOS and Linux**

```sh
./secret-share serve --port 5050
```

**Windows PowerShell**

```powershell
.\secret-share.exe serve --port 5050
```

Open [127.0.0.1:5050](http://127.0.0.1:5050). To check readiness, replace `serve` with `check` in a second terminal. Stop with **Ctrl+C**. Restart from the same folder to reuse `.secret-share/`, or [set a fixed data directory](docs/guide.md#check-and-restart-the-server) before moving the executable.

</details>

<a name="build-from-source"></a>
<details>
<summary><strong>Cargo</strong> · Build and run from a local clone</summary>

Install [stable Rust and a C compiler](docs/guide.md#build-from-source). Build from the repository root.

```sh
cargo build --release --locked
```

Start the server and open [127.0.0.1:5050](http://127.0.0.1:5050).

```sh
./target/release/secret-share serve --port 5050
```

In a second terminal, run `./target/release/secret-share check --port 5050`. A successful check exits silently. Stop the server with **Ctrl+C**. Restart from the repository root to reuse the database and key in `.secret-share/`.

</details>

<a name="build-with-docker-compose"></a>
<details>
<summary><strong>Docker Compose</strong> · Use the published image or build from source</summary>

**Run the published image.** Start in an empty folder. These commands [download compose.yaml](https://raw.githubusercontent.com/JuanFontes/one-time-secret-share/v2.3.2/compose.yaml) and start the service. If you saved the file manually, run only the second line.

```sh
curl -fsSL -o compose.yaml https://raw.githubusercontent.com/JuanFontes/one-time-secret-share/v2.3.2/compose.yaml &&
  docker compose up -d --wait
```

**Build from a clone.** Compose automatically loads [compose.override.yaml](compose.override.yaml) to build a local image and keep the `secret-share-v2` project name.

```sh
git clone https://github.com/JuanFontes/one-time-secret-share.git
cd one-time-secret-share
docker compose up -d --build --wait --wait-timeout 90
```

Open [127.0.0.1:5050](http://127.0.0.1:5050). Both setups accept [optional settings](docs/guide.md#configuration) from the shell or a `.env` file next to `compose.yaml`. If port 5050 is busy, put `PORT=5051` in `.env`, repeat the startup command and open [127.0.0.1:5051](http://127.0.0.1:5051).

**Already running the service?** The quick start, Compose download and clone use different volumes by default. [Check your project and volume](docs/guide.md#docker-compose) before switching to keep your database and key.

| Task | Command |
| --- | --- |
| Check the service | `docker compose ps` |
| View logs | `docker compose logs --tail 50 web` |
| Stop and keep the volume | `docker compose down` |

</details>

**Coming from v1?** The Python version lives on [`legacy/v1`](https://github.com/JuanFontes/one-time-secret-share/tree/legacy/v1) and at [`v1.0.0`](https://github.com/JuanFontes/one-time-secret-share/tree/v1.0.0). Version 2 uses a separate volume. [Plan the switch](docs/guide.md#upgrading-an-existing-installation) if you have pending links.

## Tech stack

| Technology | Responsibility |
| --- | --- |
| [Rust, Axum and Tokio](src/main.rs) | Serve [HTTP requests](src/web.rs) and clean up expired records in one process. |
| [MiniJinja](src/views.rs) | Renders [HTML templates](app/templates/) with [static assets](app/static/) embedded in the executable. |
| [SQLite and SQLx](src/store.rs) | Store encrypted messages and token hashes. A write transaction allows only one successful reveal. |
| [Fernet](src/config.rs) | Encrypts messages at rest and supports [key rotation](docs/guide.md#key-rotation). |
| [HMAC-SHA256](src/auth.rs) | Signs time-limited forms tied to the browser session and the requested action. |
| [Docker Compose](compose.yaml) | Runs the published image with persistent storage. The [override](compose.override.yaml) builds the [image](Dockerfile) from a clone. |

## Privacy and limits

> [!IMPORTANT]
> **Anyone with the link can reveal the message first.** Share it through a trusted channel. The server handles plaintext during creation and retrieval.
>
> **Protect the data volume and its backups.** By default, the database and the key that decrypts pending messages live together.

| Question | What to expect |
| --- | --- |
| How much text fits? | Up to **16,384 UTF-8 bytes**. The app normalizes line endings to LF, preserves surrounding whitespace and rejects blank messages and null characters. |
| What if I leave the editor open? | With JavaScript, the editor refreshes an aging form before sending. If the refresh fails, your draft stays in the tab for another attempt. Without JavaScript, submit within 30 minutes of opening the form. |
| What if I leave the preview open? | After 30 minutes the form can expire before the link does. Choose **Refresh preview**, then **Reveal secret**. Refreshing leaves the message untouched and keeps the original deadline. |
| What if the connection drops? | A decryption or commit failure rolls back deletion. If the connection drops after the commit, you may need a new link even if you never saw the text. |
| When does expired data disappear? | Expiration blocks retrieval immediately. The server checks once a minute and deletes expired rows in batches. Downtime, database contention and backups can extend retention. |
| What stays on my device? | Responses use `no-store`. The script clears sensitive fields on exit and replaces result and reveal history entries. Copies can remain in clipboards, screenshots, extensions and backups. |
| Do I need JavaScript? | Cookies are required for signed forms. With JavaScript off, you can still create, reveal and revoke links. Copy text manually. The extra browser history protections require JavaScript. |

Used, revoked, expired and unknown links all show the same message on a reveal attempt. Database deletion cannot guarantee forensic erasure.

## Documentation

- **Run the service** with the [Docker guide](docs/guide.md#run-with-docker), [configuration reference](docs/guide.md#configuration) and [HTTPS setup](docs/guide.md#optional-https-access).
- **Maintain an installation** with the [upgrade guide](docs/guide.md#upgrading-an-existing-installation), [release notes](https://github.com/JuanFontes/one-time-secret-share/releases) and [key rotation instructions](docs/guide.md#key-rotation).

## Contributing

[Open an issue](https://github.com/JuanFontes/one-time-secret-share/issues) with steps to reproduce the problem, your platform and the version you ran. Use fictional messages. Leave real secrets, active links, keys and database files out of reports and screenshots.

For a pull request, follow the [development guide](docs/guide.md#development-and-verification), run the [checks](docs/guide.md#verification) for the behavior you changed and describe how you tested it.

## License

[MIT](LICENSE). The server uses [qrcode](app/static/qrcode-license.txt) to draw one-time URLs locally. The bundled icons come from Lucide Static 1.94.0. See the [Lucide and Feather license notices](app/static/lucide-license.txt).
