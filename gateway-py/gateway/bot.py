from pathlib import Path
from typing import Any, Protocol


class BotLike(Protocol):
    """网关依赖的 bot 最小接口，便于测试替身。"""

    async def send_typing(self, user_id: str) -> None: ...
    async def stop_typing(self, user_id: str) -> None: ...
    async def reply(self, msg: Any, text: str) -> None: ...
    async def send(self, user_id: str, text: str) -> None: ...


def create_bot(credentials_dir: str):
    """创建真实 SDK 实例（WeixinBot 满足 BotLike 协议）。"""
    from weixin_bot import WeixinBot

    path = Path(credentials_dir)
    path.mkdir(parents=True, exist_ok=True)
    return WeixinBot(token_path=path / "credentials.json")
