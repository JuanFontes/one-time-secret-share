"""Check the release archives against the tested executables and source licenses."""

import hashlib
import sys
import tarfile
import tomllib
import zipfile
from pathlib import Path

binaries, output = map(Path, sys.argv[1:])
version = tomllib.loads(Path("Cargo.toml").read_text())["package"]["version"]
licenses = {
    "LICENSE": Path("LICENSE").read_bytes(),
    "lucide-license.txt": Path("app/static/lucide-license.txt").read_bytes(),
    "qrcode-license.txt": Path("app/static/qrcode-license.txt").read_bytes(),
}
sums = {}
for platform in ("linux-arm64", "linux-x86_64", "macos-arm64", "windows-x86_64"):
    windows = platform == "windows-x86_64"
    binary = "secret-share.exe" if windows else "secret-share"
    suffix = ".zip" if windows else ".tar.gz"
    archive = output / f"secret-share-{version}-{platform}{suffix}"
    expected = {binary: (binaries / platform / binary).read_bytes(), **licenses}
    if windows:
        with zipfile.ZipFile(archive) as package:
            assert sorted(package.namelist()) == sorted(expected), archive
            for name, contents in expected.items():
                assert package.read(name) == contents, (archive, name)
    else:
        with tarfile.open(archive, "r:gz") as package:
            assert sorted(package.getnames()) == sorted(expected), archive
            assert package.getmember(binary).mode == 0o755, archive
            for name, contents in expected.items():
                assert package.extractfile(name).read() == contents, (archive, name)
    sums[archive.name] = hashlib.sha256(archive.read_bytes()).hexdigest()

assert {path.name for path in output.iterdir()} == {*sums, "SHA256SUMS"}
expected_sums = [f"{digest}  {name}" for name, digest in sums.items()]
assert (output / "SHA256SUMS").read_text().splitlines() == expected_sums
