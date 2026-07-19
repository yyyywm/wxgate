import pytest

from gateway.config import load_config


def test_load_config_uses_defaults():
    config = load_config({"AGENT_WEBHOOK_URL": "http://127.0.0.1:9000/webhook"})
    assert config.port == 8787
    assert config.webhook_timeout_ms == 60000
    assert config.credentials_dir == "./.credentials"
    assert config.typing_keepalive_ms == 5000


def test_load_config_requires_webhook_url():
    with pytest.raises(ValueError, match="AGENT_WEBHOOK_URL is required"):
        load_config({})


def test_load_config_reads_overrides():
    config = load_config({
        "AGENT_WEBHOOK_URL": "http://a/b",
        "PORT": "9999",
        "WEBHOOK_TIMEOUT_MS": "3000",
        "CREDENTIALS_DIR": "/tmp/creds",
        "TYPING_KEEPALIVE_MS": "1000",
    })
    assert config.port == 9999
    assert config.agent_webhook_url == "http://a/b"
    assert config.webhook_timeout_ms == 3000
    assert config.credentials_dir == "/tmp/creds"
    assert config.typing_keepalive_ms == 1000
