import asyncio
import sys
import time
from typing import Any, Awaitable

from .bot import BotLike
from .chunk import chunk_text
from .webhook import call_agent_webhook

UNSUPPORTED_REPLY = "暂不支持该消息类型"
AGENT_DOWN_REPLY = "agent 无响应，请稍后再试"


async def _swallow(coro: Awaitable[Any]) -> None:
    try:
        await coro
    except Exception:
        pass


class Dispatcher:
    def __init__(self, bot: BotLike, *, agent_webhook_url: str,
                 webhook_timeout_ms: int, typing_keepalive_ms: int):
        self.bot = bot
        self.agent_webhook_url = agent_webhook_url
        self.webhook_timeout_ms = webhook_timeout_ms
        self.typing_keepalive_ms = typing_keepalive_ms
        self.seen_users: set[str] = set()  # 进程生命周期内增长，供 /health 的 cached_users

    async def handle_message(self, msg: Any) -> None:
        self.seen_users.add(msg.user_id)
        is_text = msg.type == "text" or (msg.type == "voice" and msg.text != "[voice]")
        if not is_text:
            await _swallow(self.bot.reply(msg, UNSUPPORTED_REPLY))
            return
        await _swallow(self.bot.send_typing(msg.user_id))
        keepalive = asyncio.create_task(self._typing_keepalive(msg.user_id))
        try:
            reply = await call_agent_webhook(self.agent_webhook_url, {
                "msg_id": str(msg.raw.get("message_id", "")),
                "user_id": msg.user_id,
                "text": msg.text,
                "ts": int(time.time()),
            }, self.webhook_timeout_ms)
        except Exception as exc:
            print(f"[gateway] agent webhook error (user {msg.user_id}): {exc}", file=sys.stderr)
            await _swallow(self.bot.stop_typing(msg.user_id))
            await _swallow(self.bot.reply(msg, AGENT_DOWN_REPLY))
        else:
            if reply:
                for chunk in chunk_text(reply):
                    try:
                        await self.bot.reply(msg, chunk)  # reply 自动取消 typing
                    except Exception as exc:
                        # 微信侧发送失败不能误报为 agent 无响应
                        print(f"[gateway] wechat reply error (user {msg.user_id}): {exc}", file=sys.stderr)
            else:
                await _swallow(self.bot.stop_typing(msg.user_id))
        finally:
            keepalive.cancel()

    async def _typing_keepalive(self, user_id: str) -> None:
        while True:
            await asyncio.sleep(self.typing_keepalive_ms / 1000)
            await _swallow(self.bot.send_typing(user_id))


def create_dispatcher(bot: BotLike, *, agent_webhook_url: str,
                      webhook_timeout_ms: int, typing_keepalive_ms: int) -> Dispatcher:
    return Dispatcher(bot, agent_webhook_url=agent_webhook_url,
                      webhook_timeout_ms=webhook_timeout_ms,
                      typing_keepalive_ms=typing_keepalive_ms)
