"""最小 echo agent：按契约接收网关 webhook 并同步返回 reply。"""
from aiohttp import web


async def handle(request: web.Request) -> web.Response:
    body = await request.json()
    print(f"[echo-agent] from={body['user_id']} msg_id={body['msg_id']} text={body['text']!r}")
    return web.json_response({"reply": f"Echo: {body['text']}"})


app = web.Application()
app.router.add_post("/webhook", handle)

if __name__ == "__main__":
    web.run_app(app, host="127.0.0.1", port=9000)
