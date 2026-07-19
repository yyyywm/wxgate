import asyncio

import pytest
from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer

from gateway.webhook import call_agent_webhook

PAYLOAD = {"msg_id": "42", "user_id": "u1", "text": "hi", "ts": 1721376000}


def make_client(app: web.Application) -> TestClient:
    return TestClient(TestServer(app))


async def test_returns_reply_string():
    async def handler(request: web.Request) -> web.Response:
        body = await request.json()
        assert body == PAYLOAD
        return web.json_response({"reply": f"Echo: {body['text']}"})

    app = web.Application()
    app.router.add_post("/webhook", handler)
    async with make_client(app) as client:
        url = str(client.make_url("/webhook"))
        assert await call_agent_webhook(url, PAYLOAD, 5000) == "Echo: hi"


async def test_returns_none_when_reply_missing_or_empty():
    async def handler(_request: web.Request) -> web.Response:
        return web.json_response({})

    app = web.Application()
    app.router.add_post("/webhook", handler)
    async with make_client(app) as client:
        url = str(client.make_url("/webhook"))
        assert await call_agent_webhook(url, PAYLOAD, 5000) is None


async def test_raises_on_non_200():
    async def handler(_request: web.Request) -> web.Response:
        return web.Response(status=500)

    app = web.Application()
    app.router.add_post("/webhook", handler)
    async with make_client(app) as client:
        url = str(client.make_url("/webhook"))
        with pytest.raises(RuntimeError, match="500"):
            await call_agent_webhook(url, PAYLOAD, 5000)


async def test_raises_on_timeout():
    async def handler(_request: web.Request) -> web.Response:
        await asyncio.sleep(1)
        return web.json_response({"reply": "too late"})

    app = web.Application()
    app.router.add_post("/webhook", handler)
    async with make_client(app) as client:
        url = str(client.make_url("/webhook"))
        with pytest.raises(Exception):
            await call_agent_webhook(url, PAYLOAD, 100)


async def test_returns_none_for_non_dict_json_body():
    async def handler(_request: web.Request) -> web.Response:
        return web.json_response([])

    app = web.Application()
    app.router.add_post("/webhook", handler)
    async with make_client(app) as client:
        url = str(client.make_url("/webhook"))
        assert await call_agent_webhook(url, PAYLOAD, 5000) is None
