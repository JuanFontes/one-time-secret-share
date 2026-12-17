"""Probe the local container without relying on DNS or a reverse proxy."""

import os
from http.client import HTTPConnection
from urllib.parse import urlsplit

if __name__ == "__main__":
    host = urlsplit(os.environ.get("PUBLIC_ORIGIN", "")).netloc or "localhost"
    connection = HTTPConnection("127.0.0.1", 5000, timeout=2)
    connection.request("GET", "/healthz", headers={"Host": host})
    if connection.getresponse().status != 200:
        raise SystemExit(1)
