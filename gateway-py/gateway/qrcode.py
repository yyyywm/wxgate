"""Render the login QR code in the terminal.

The SDK prints the login URL to stderr only. This module wraps ``sys.stderr``
with a proxy that passes everything through unchanged and additionally renders
a terminal QR code whenever a login URL appears.
"""

from __future__ import annotations

import re
import sys
from typing import IO

_LOGIN_URL_RE = re.compile(r"https://liteapp\.weixin\.qq\.com/\S+")


def extract_login_url(text: str) -> str | None:
    """Return the first login URL found in *text*, or None."""
    match = _LOGIN_URL_RE.search(text)
    return match.group(0) if match else None


def _render_qr(url: str, stream: IO[str]) -> None:
    """Render *url* as a half-block terminal QR (mirrors the upstream example)."""
    try:
        import qrcode as qrlib
    except ImportError:
        return
    qr = qrlib.QRCode(border=2)
    qr.add_data(url)
    qr.make(fit=True)
    matrix = qr.get_matrix()
    rows = len(matrix)
    for y in range(0, rows, 2):
        line = []
        for x in range(len(matrix[0])):
            top = matrix[y][x]
            bottom = matrix[y + 1][x] if y + 1 < rows else False
            if top and bottom:
                line.append("█")
            elif top:
                line.append("▀")
            elif bottom:
                line.append("▄")
            else:
                line.append(" ")
        stream.write("".join(line) + "\n")


class _QrStderrProxy:
    """stderr passthrough that renders a QR when a login URL is written."""

    def __init__(self, wrapped: IO[str]) -> None:
        self._wrapped = wrapped

    def write(self, text: str) -> int:
        url = extract_login_url(text)
        if url is not None:
            _render_qr(url, self._wrapped)
        return self._wrapped.write(text)

    def flush(self) -> None:
        return self._wrapped.flush()

    def __getattr__(self, name: str):
        return getattr(self._wrapped, name)


_installed = False


def install_qrcode_renderer() -> None:
    """Wrap ``sys.stderr`` with the QR-rendering proxy. Idempotent."""
    global _installed
    if _installed:
        return
    sys.stderr = _QrStderrProxy(sys.stderr)
    _installed = True
