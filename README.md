# ibotagent — WeChat Agent Gateway

让所有 agent 通过统一的本地 HTTP 接口接入微信（基于微信 iLink Bot API 与 [epiral/weixin-bot](https://github.com/epiral/weixin-bot) SDK）。

```
微信用户 ←→ iLink API ←→ [Gateway: SDK + 本地 HTTP] ←webhook/HTTP→ 你的 Agent
```

## 两套实现（契约一致，按生态任选）

| 目录 | 技术栈 | 启动 |
|---|---|---|
| `gateway-node/` | Node.js >= 22.6 + `@pinixai/weixin-bot` | `AGENT_WEBHOOK_URL=... npm start` |
| `gateway-py/` | Python >= 3.11 + `weixin-bot-sdk` | `AGENT_WEBHOOK_URL=... python -m gateway.main` |

## Agent 接口（两语言相同）

- 收消息：网关 `POST {AGENT_WEBHOOK_URL}`，body `{msg_id, user_id, text, ts}`；agent 同步返回 `{"reply": "..."}` 即回微信
- 发消息：`POST http://127.0.0.1:8787/send`，body `{"user_id": "...", "text": "..."}`（该用户需先发过消息，否则 409）
- 健康检查：`GET http://127.0.0.1:8787/health`

`examples/echo_agent.py` 是最小 agent 示例。

## 文档

- 设计 spec：`docs/superpowers/specs/2026-07-19-wechat-gateway-design.md`
- 实现计划：`docs/superpowers/plans/2026-07-19-wechat-agent-gateway.md`

## 当前范围（MVP）

文本消息（含语音转写直通）、单默认 agent、typing 状态、长回复按语义边界分片发送、终端二维码登录。不含：图片/文件/视频消息、语音发送、多 agent 路由、流式回复、鉴权（仅监听 127.0.0.1）。
