import os
from dataclasses import dataclass


@dataclass(frozen=True)
class Config:
    port: int
    agent_webhook_url: str
    webhook_timeout_ms: int
    credentials_dir: str
    typing_keepalive_ms: int


def load_config(env: dict[str, str] | None = None) -> Config:
    env = os.environ if env is None else env
    url = env.get("AGENT_WEBHOOK_URL")
    if not url:
        raise ValueError("AGENT_WEBHOOK_URL is required")
    return Config(
        port=int(env.get("PORT", "8787")),
        agent_webhook_url=url,
        webhook_timeout_ms=int(env.get("WEBHOOK_TIMEOUT_MS", "60000")),
        credentials_dir=env.get("CREDENTIALS_DIR", "./.credentials"),
        typing_keepalive_ms=int(env.get("TYPING_KEEPALIVE_MS", "5000")),
    )
