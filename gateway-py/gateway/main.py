import threading

from aiohttp import web

from .bot import create_bot
from .config import load_config
from .dispatcher import create_dispatcher
from .qrcode import install_qrcode_renderer
from .server import create_app


def _run_http(app: web.Application, port: int) -> None:
    web.run_app(app, host="127.0.0.1", port=port, print=None)


def main() -> None:
    config = load_config()
    bot = create_bot(config.credentials_dir)
    dispatcher = create_dispatcher(
        bot,
        agent_webhook_url=config.agent_webhook_url,
        webhook_timeout_ms=config.webhook_timeout_ms,
        typing_keepalive_ms=config.typing_keepalive_ms,
    )
    bot.on_message(dispatcher.handle_message)

    app = create_app(bot, credentials_dir=config.credentials_dir, seen_users=dispatcher.seen_users)
    threading.Thread(target=_run_http, args=(app, config.port), daemon=True).start()
    print(f"[gateway] listening on 127.0.0.1:{config.port}", flush=True)

    install_qrcode_renderer()
    bot.login()
    bot.run()  # 同步阻塞，内部 asyncio.run


if __name__ == "__main__":
    main()
