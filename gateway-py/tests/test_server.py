from aiohttp.test_utils import TestClient, TestServer

from gateway.server import create_app

SERVER_OPTS = {"credentials_dir": "/nonexistent-gateway-test-dir", "seen_users": {"u1", "u2"}}


class FakeBot:
    def __init__(self):
        self.sent: list[tuple[str, str]] = []
        self.fail_with: Exception | None = None

    async def send(self, user_id: str, text: str) -> None:
        if self.fail_with:
            raise self.fail_with
        self.sent.append((user_id, text))


async def test_health():
    app = create_app(FakeBot(), **SERVER_OPTS)
    async with TestClient(TestServer(app)) as client:
        resp = await client.get("/health")
        assert resp.status == 200
        assert await resp.json() == {"ok": True, "logged_in": False, "cached_users": 2}


async def test_send_ok():
    bot = FakeBot()
    app = create_app(bot, **SERVER_OPTS)
    async with TestClient(TestServer(app)) as client:
        resp = await client.post("/send", json={"user_id": "u1", "text": "hello"})
        assert resp.status == 200
        assert await resp.json() == {"ok": True}
        assert bot.sent == [("u1", "hello")]


async def test_send_without_context_token_returns_409():
    bot = FakeBot()
    bot.fail_with = RuntimeError("No cached context token for user u9. Reply to an incoming message first.")
    app = create_app(bot, **SERVER_OPTS)
    async with TestClient(TestServer(app)) as client:
        resp = await client.post("/send", json={"user_id": "u9", "text": "hello"})
        assert resp.status == 409
        assert await resp.json() == {"ok": False, "error": "no context_token for user"}


async def test_send_missing_fields_returns_400():
    app = create_app(FakeBot(), **SERVER_OPTS)
    async with TestClient(TestServer(app)) as client:
        resp = await client.post("/send", json={"user_id": "u1"})
        assert resp.status == 400


async def test_send_non_object_body_returns_400():
    app = create_app(FakeBot(), **SERVER_OPTS)
    async with TestClient(TestServer(app)) as client:
        resp = await client.post("/send", data="null", headers={"Content-Type": "application/json"})
        assert resp.status == 400


async def test_unknown_path_returns_404():
    app = create_app(FakeBot(), **SERVER_OPTS)
    async with TestClient(TestServer(app)) as client:
        resp = await client.get("/nope")
        assert resp.status == 404
        assert await resp.json() == {"ok": False, "error": "not found"}
