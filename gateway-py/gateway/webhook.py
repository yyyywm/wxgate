from typing import Any

import aiohttp


async def call_agent_webhook(url: str, payload: dict[str, Any], timeout_ms: int) -> str | None:
    timeout = aiohttp.ClientTimeout(total=timeout_ms / 1000)
    async with aiohttp.ClientSession(timeout=timeout) as session:
        async with session.post(url, json=payload) as resp:
            if resp.status != 200:
                raise RuntimeError(f"agent webhook returned {resp.status}")
            body = await resp.json()
    if body is not None and not isinstance(body, dict):
        return None
    reply = body.get("reply")
    return reply if isinstance(reply, str) and reply else None
