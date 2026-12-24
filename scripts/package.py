"""Package tested CI binaries from the repository root with Python 3.11+."""

import gzip
import hashlib
import sys
import tarfile
import tomllib
import zipfile
from pathlib import Path

if len(sys.argv) != 3:
    sys.exit("Usage: python3 scripts/package.py BINARIES NEW_OUTPUT_DIRECTORY")
binaries, output = map(Path, sys.argv[1:])
version = tomllib.loads(Path("Cargo.toml").read_text())["package"]["version"]
licenses = (
    Path("LICENSE"),
    Path("app/static/lucide-license.txt"),
    Path("app/static/qrcode-license.txt"),
)
targets = (
    binaries / "linux-arm64/secret-share",
    binaries / "linux-x86_64/secret-share",
    binaries / "macos-arm64/secret-share",
    binaries / "windows-x86_64/secret-share.exe",
)
for binary in targets:
    if not binary.is_file() or not binary.stat().st_size:
        sys.exit(f"Missing or empty executable: {binary}")

output.mkdir()
sums = []
for binary in targets:
    prefix = f"secret-share-{version}-{binary.parent.name}"
    if binary.suffix == ".exe":
        archive = output / f"{prefix}.zip"
        with zipfile.ZipFile(archive, "w") as package:
            for path in (binary, *licenses):
                package.writestr(
                    zipfile.ZipInfo(path.name), path.read_bytes(), zipfile.ZIP_DEFLATED
                )
    else:
        archive = output / f"{prefix}.tar.gz"
        with (
            gzip.GzipFile(archive, "wb", mtime=0) as stream,
            tarfile.open(fileobj=stream, mode="w") as package,
        ):
            for path in (binary, *licenses):
                # Artifact downloads lose the executable bit. Set the modes explicitly.
                item = tarfile.TarInfo(path.name)
                item.mode = 0o755 if path == binary else 0o644
                item.size = path.stat().st_size
                with path.open("rb") as file:
                    package.addfile(item, file)
    sums.append(f"{hashlib.sha256(archive.read_bytes()).hexdigest()}  {archive.name}\n")

(output / "SHA256SUMS").write_text("".join(sums))
