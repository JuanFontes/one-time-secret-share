"""Compare two isolated local instances with synthetic messages. No user databases."""

import argparse
import re
from html import unescape
from secrets import token_hex
from statistics import median
from time import perf_counter_ns

from tests import smoke


def measure(port):
    smoke.PORT = port
    message = token_hex(64)
    start = perf_counter_ns()
    token, session = smoke.form_for("/")
    status, page, _ = smoke.request("POST", "/", session, form_token=token, secret=message)
    assert status == 200, f"Unexpected creation status {status} on port {port}"
    path = re.search(r"/secret/[a-zA-Z0-9_-]{43}", unescape(page))[0]
    form, cookie = smoke.form_for(path)
    status, body, _ = smoke.request("POST", path, cookie, form_token=form)
    assert status == 200 and message in body
    return (perf_counter_ns() - start) / 1_000_000


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("ports", metavar="PORT", type=int, nargs=2)
    ports = parser.parse_args().ports
    if ports[0] == ports[1]:
        parser.error("Use different ports for the two services")
    samples = {port: [] for port in ports}
    # Alternate the first service to reduce order effects. Stay within v1 limits.
    for index in range(17):
        for port in ports:
            elapsed = measure(port)
            if index >= 2:
                samples[port].append(elapsed)
        ports.reverse()
    for port, times in samples.items():
        print(f"{port}  n={len(times)}  median={median(times):.2f} ms  "
              f"range={min(times):.2f}–{max(times):.2f} ms")
