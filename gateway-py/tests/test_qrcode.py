import io
import sys

import gateway.qrcode as qrmod
from gateway.qrcode import extract_login_url, install_qrcode_renderer

URL = "https://liteapp.weixin.qq.com/q/ABC123xyz"


def test_extract_sdk_log_line():
    # The SDK writes the URL on its own line followed by a newline.
    assert extract_login_url(f"{URL}\n") == URL


def test_extract_url_mid_line_with_noise():
    assert extract_login_url(f"[weixin-bot] open {URL} to login\n") == URL


def test_extract_no_url():
    assert extract_login_url("[weixin-bot] scanning...\n") is None


def test_extract_empty_string():
    assert extract_login_url("") is None


def test_install_idempotent_and_passthrough(monkeypatch):
    monkeypatch.setattr(qrmod, "_installed", False)
    buf = io.StringIO()
    monkeypatch.setattr(sys, "stderr", buf)

    install_qrcode_renderer()
    first = sys.stderr
    install_qrcode_renderer()

    # Second install must not wrap again.
    assert sys.stderr is first

    # Plain writes pass through to the original stream exactly once.
    sys.stderr.write("hello")
    assert buf.getvalue() == "hello"
