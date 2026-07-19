import asyncio

from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer

from gateway.dispatcher import create_dispatcher

OPTS = {"webhook_timeout_ms": 2000, "typing_keepalive_ms": 10}


class FakeMsg:
    def __init__(self, text: str = "hi", type: str = "text"):
        self.user_id = "u1"
        self.text = text
        self.type = type
        self.raw = {"message_id": 42}


class FakeBot:
    def __init__(self):
        self.calls: list[str] = []
        self.replies: list[str] = []
        self.fail_next_reply = False

    async def send_typing(self, user_id: str) -> None:
        self.calls.append(f"typing:{user_id}")

    async def stop_typing(self, user_id: str) -> None:
        self.calls.append(f"stop:{user_id}")

    async def reply(self, _msg, text: str) -> None:
        if self.fail_next_reply:
            self.fail_next_reply = False
            raise RuntimeError("wechat send failed")
        self.calls.append("reply")
        self.replies.append(text)

    async def send(self, user_id: str, text: str) -> None:
        self.calls.append(f"send:{user_id}:{text}")


async def post_json(request: web.Request) -> web.Response:
    body = await request.json()
    request.app["received"].append(body)
    return web.json_response(request.app["response"])


def make_agent_app(response: dict) -> web.Application:
    app = web.Application()
    app["response"] = response
    app["received"] = []
    app.router.add_post("/webhook", post_json)
    return app


async def test_media_message_gets_unsupported_reply():
    bot = FakeBot()
    dispatcher = create_dispatcher(bot, agent_webhook_url="http://127.0.0.1:1", **OPTS)
    await dispatcher.handle_message(FakeMsg(text="[image]", type="image"))
    assert bot.replies == ["暂不支持该消息类型"]
    assert bot.calls == ["reply"]


async def test_text_message_typing_then_reply_without_stop():
    bot = FakeBot()
    app = make_agent_app({"reply": "pong"})
    async with TestClient(TestServer(app)) as client:
        dispatcher = create_dispatcher(bot, agent_webhook_url=str(client.make_url("/webhook")), **OPTS)
        await dispatcher.handle_message(FakeMsg())
        assert app["received"][0]["user_id"] == "u1"
        assert app["received"][0]["msg_id"] == "42"
    assert bot.replies == ["pong"]
    assert "typing:u1" in bot.calls
    assert "stop:u1" not in bot.calls  # reply 自动取消 typing
    assert "u1" in dispatcher.seen_users


async def test_empty_reply_stops_typing_without_reply():
    bot = FakeBot()
    app = make_agent_app({})
    async with TestClient(TestServer(app)) as client:
        dispatcher = create_dispatcher(bot, agent_webhook_url=str(client.make_url("/webhook")), **OPTS)
        await dispatcher.handle_message(FakeMsg())
    assert bot.replies == []
    assert "stop:u1" in bot.calls


async def test_webhook_failure_stops_typing_and_replies_error():
    bot = FakeBot()
    # 端口 1 不可连接 → 连接失败分支
    dispatcher = create_dispatcher(bot, agent_webhook_url="http://127.0.0.1:1", **OPTS)
    await dispatcher.handle_message(FakeMsg())
    assert bot.replies == ["agent 无响应，请稍后再试"]
    assert "stop:u1" in bot.calls


async def test_typing_keepalive_fires_while_waiting():
    bot = FakeBot()

    async def slow_handler(_request: web.Request) -> web.Response:
        await asyncio.sleep(0.06)
        return web.json_response({"reply": "slow"})

    app = web.Application()
    app.router.add_post("/webhook", slow_handler)
    async with TestClient(TestServer(app)) as client:
        dispatcher = create_dispatcher(bot, agent_webhook_url=str(client.make_url("/webhook")), **OPTS)
        await dispatcher.handle_message(FakeMsg())
    typing_calls = bot.calls.count("typing:u1")
    assert typing_calls >= 2, f"expected keepalive typing calls, got {typing_calls}"
    assert bot.replies == ["slow"]


async def test_voice_with_transcript_goes_through_text_flow():
    bot = FakeBot()
    app = make_agent_app({"reply": "pong"})
    async with TestClient(TestServer(app)) as client:
        dispatcher = create_dispatcher(bot, agent_webhook_url=str(client.make_url("/webhook")), **OPTS)
        await dispatcher.handle_message(FakeMsg(text="你好", type="voice"))
        assert app["received"][0]["text"] == "你好"
    assert bot.replies == ["pong"]


async def test_voice_without_transcript_gets_unsupported_reply():
    bot = FakeBot()
    dispatcher = create_dispatcher(bot, agent_webhook_url="http://127.0.0.1:1", **OPTS)
    await dispatcher.handle_message(FakeMsg(text="[voice]", type="voice"))
    assert bot.replies == ["暂不支持该消息类型"]
    assert bot.calls == ["reply"]  # 无 typing 即证明未走文本流程


async def test_long_reply_is_chunked():
    bot = FakeBot()
    reply = "a" * 1500 + "\n\n" + "b" * 1500
    app = make_agent_app({"reply": reply})
    async with TestClient(TestServer(app)) as client:
        dispatcher = create_dispatcher(bot, agent_webhook_url=str(client.make_url("/webhook")), **OPTS)
        await dispatcher.handle_message(FakeMsg())
    assert len(bot.replies) == 2
    assert all(len(r) <= 2000 for r in bot.replies)
    assert "".join(bot.replies) == reply


async def test_wechat_reply_failure_no_agent_down_reply():
    bot = FakeBot()
    bot.fail_next_reply = True
    app = make_agent_app({"reply": "pong"})
    async with TestClient(TestServer(app)) as client:
        dispatcher = create_dispatcher(bot, agent_webhook_url=str(client.make_url("/webhook")), **OPTS)
        await dispatcher.handle_message(FakeMsg())
    assert "agent 无响应，请稍后再试" not in bot.replies
    assert "stop:u1" not in bot.calls
