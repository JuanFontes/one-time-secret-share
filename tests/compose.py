"""Check the downloaded and cloned Compose configurations without starting Docker."""

import json
import os
import shutil
import subprocess
import tempfile
import tomllib
from pathlib import Path

version = tomllib.loads(Path("Cargo.toml").read_text())["package"]["version"]
image = f"juanfontes/one-time-secret-share:{version}"
download = f"https://raw.githubusercontent.com/JuanFontes/one-time-secret-share/v{version}/compose.yaml"
defaults = {
    "PORT": "5050",
    "PUBLIC_ORIGIN": "",
    "CREATIONS_PER_MINUTE": "20",
    "GLOBAL_CREATIONS_PER_MINUTE": "120",
}
custom = {
    "PORT": "5051",
    "PUBLIC_ORIGIN": "https://share.example.com",
    "CREATIONS_PER_MINUTE": "7",
    "GLOBAL_CREATIONS_PER_MINUTE": "55",
}
ignored_keys = {"SECRET_KEY": "ignored", "PREVIOUS_SECRET_KEYS": "ignored-too"}


def check(folder, project, settings, **overrides):
    env = {key: os.environ[key] for key in ("HOME", "PATH")}
    rendered = subprocess.check_output(
        ["docker", "compose", "config", "--format", "json"], cwd=folder, env=env | overrides
    )
    config = json.loads(rendered)
    assert config["name"] == project, config["name"]
    assert config["volumes"]["state"]["name"] == f"{project}_state"
    web = config["services"]["web"]
    assert web["environment"] == settings, web["environment"]
    assert web["read_only"] and web["cap_drop"] == ["ALL"]
    assert "no-new-privileges:true" in web["security_opt"]
    (binding,) = web["ports"]
    assert binding["host_ip"] == "127.0.0.1"
    assert binding["published"] == str(binding["target"]) == settings["PORT"]
    (mount,) = web["volumes"]
    assert (mount["type"], mount["source"], mount["target"]) == ("volume", "state", "/data")
    if folder.name == "download":
        assert web["image"] == image, web["image"]
        assert "build" not in web
    else:
        assert web["image"] == f"{project}-web:local", web["image"]
        assert web["build"]["context"] == str(folder)
        assert web["pull_policy"] == "build"


for doc in ("README.md", "docs/docker-hub.md", "docs/guide.md", "website/index.html"):
    text = Path(doc).read_text(encoding="utf-8")
    assert image in text and download in text, f"Check Docker release links in {doc}"

with tempfile.TemporaryDirectory() as root:
    for mode, project in [("download", "download"), ("clone", "secret-share-v2")]:
        folder = Path(root).resolve() / mode
        folder.mkdir()
        shutil.copy("compose.yaml", folder)
        if mode == "clone":
            shutil.copy("compose.override.yaml", folder)
        check(folder, project, defaults)
        dotenv = custom | ignored_keys
        (folder / ".env").write_text("".join(f"{k}={v}\n" for k, v in dotenv.items()))
        check(folder, project, custom)
        check(
            folder, "custom", custom | {"PORT": "5052"},
            COMPOSE_PROJECT_NAME="custom", PORT="5052", **ignored_keys,
        )
