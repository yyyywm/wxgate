from pathlib import Path

from aiohttp import web

from .bot import BotLike


def create_app(bot: BotLike, *, credentials_dir: str, seen_users: set[str]) -> web.Application:
    async def health(_request: web.Request) -> web.Response:
        logged_in = (Path(credentials_dir) / "credentials.json").exists()
        return web.json_response({"ok": True, "logged_in": logged_in, "cached_users": len(seen_users)})

    async def send(request: web.Request) -> web.Response:
        try:
            body = await request.json()
        except Exception:
            return web.json_response({"ok": False, "error": "invalid json"}, status=400)
        if not isinstance(body, dict):
            return web.json_response({"ok": False, "error": "user_id and text are required"}, status=400)
        user_id, text = body.get("user_id"), body.get("text")
        if not isinstance(user_id, str) or not user_id or not isinstance(text, str) or not text:
            return web.json_response({"ok": False, "error": "user_id and text are required"}, status=400)
        try:
            await bot.send(user_id, text)
            return web.json_response({"ok": True})
        except Exception as exc:
            message = str(exc)
            if "No cached context token" in message:
                return web.json_response({"ok": False, "error": "no context_token for user"}, status=409)
            if "cannot be empty" in message:
                return web.json_response({"ok": False, "error": "text cannot be empty"}, status=400)
            return web.json_response({"ok": False, "error": message}, status=500)

    async def not_found(_request: web.Request) -> web.Response:
        return web.json_response({"ok": False, "error": "not found"}, status=404)

    app = web.Application()
    app.router.add_get("/health", health)
    app.router.add_post("/send", send)
    app.router.add_route("*", "/{tail:.*}", not_found)
    return app
