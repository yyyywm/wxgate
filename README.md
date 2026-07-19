# ibotagent — WeChat Agent Gateway

让所有 agent 通过统一的本地 HTTP 接口接入微信（基于微信 iLink Bot API 与 [epiral/weixin-bot](https://github.com/epiral/weixin-bot) SDK）。

```
微信用户 ←→ iLink API ←→ [Gateway: SDK + 本地 HTTP] ←webhook/HTTP→ 你的 Agent
```

## 快速开始（5 分钟跑通）

**第 1 步：启动网关**（两套实现契约一致，按生态任选其一）

```bash
# Node.js 版（要求 >= 22.6）
cd gateway-node
npm install        # 注意：不要用 --ignore-scripts（postinstall 要为 SDK 构建 dist）
export AGENT_WEBHOOK_URL=http://127.0.0.1:9000/webhook
npm start
```

```bash
# Python 版（要求 >= 3.11）
cd gateway-py
python -m venv .venv && source .venv/Scripts/activate   # POSIX: .venv/bin/activate
pip install -e ".[dev]"
export AGENT_WEBHOOK_URL=http://127.0.0.1:9000/webhook
python -m gateway.main
```

**第 2 步：扫码登录。** 首次启动时终端会直接渲染二维码，用微信扫一扫并确认即可。凭证保存在 `./.credentials/`，之后重启免扫码；会话过期（errcode -14）时 SDK 会自动弹出新的二维码。

**第 3 步：启动示例 agent 验证链路。**

```bash
cd examples && python echo_agent.py   # 监听 127.0.0.1:9000
```

**第 4 步：用微信给 bot 发一条消息。** 你会先看到"对方正在输入中"，然后收到 `Echo: <你发的内容>`。发一条语音也会把转写文本 echo 回来；发图片/文件会收到"暂不支持该消息类型"。

## 接入你自己的 agent

agent 只需要实现一个 HTTP webhook。收到微信消息时，网关会调用它：

```
POST {AGENT_WEBHOOK_URL}
Content-Type: application/json

{ "msg_id": "42", "user_id": "o9abc...", "text": "你好", "ts": 1721376000 }
```

| 字段 | 说明 |
|---|---|
| `msg_id` | 消息 id（字符串） |
| `user_id` | 发送者的 iLink 会话 id（协议不提供昵称） |
| `text` | 文本内容；语音消息为转写文本 |
| `ts` | 网关收到消息的 Unix 秒 |

agent **同步**返回 JSON 决定回复内容：

```json
{ "reply": "要发回微信的文本" }
```

- 返回 200 且 `reply` 为非空字符串 → 网关回复该文本（超 2000 字符自动按段落/换行/空格边界分片发送）
- 返回 200 但无 `reply` 或为空 → 不回复
- 非 200 / 超时（默认 60s）/ 连接失败 → 网关回复固定文案"agent 无响应，请稍后再试"，同时在 stderr 记录带 `user_id` 的错误日志

最小 agent 示例（完整可运行版见 `examples/echo_agent.py`）：

```python
from aiohttp import web

async def handle(request):
    body = await request.json()
    return web.json_response({"reply": f"Echo: {body['text']}"})

app = web.Application()
app.router.add_post("/webhook", handle)
web.run_app(app, host="127.0.0.1", port=9000)
```

```js
// Node 等价版（无依赖）
import http from "node:http";
http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const { text } = JSON.parse(body);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ reply: `Echo: ${text}` }));
  });
}).listen(9000, "127.0.0.1");
```

## 网关 API（监听 127.0.0.1:8787）

**主动发消息**

```bash
curl -X POST http://127.0.0.1:8787/send \
  -H 'Content-Type: application/json' \
  -d '{"user_id": "o9abc...", "text": "你好"}'
```

- 200 `{ "ok": true }` — 已发送
- 409 `{ "ok": false, "error": "no context_token for user" }` — 该用户从未给 bot 发过消息（或网关重启后内存中的 context_token 已失效）。协议限制：只能回复先开口的用户，无法主动发起会话
- 400 — body 非法或缺字段；500 — 其他 SDK 错误

**健康检查**

```bash
curl http://127.0.0.1:8787/health
# { "ok": true, "logged_in": true, "cached_users": 3 }
```

`logged_in` 以凭证文件是否存在为代理指标；`cached_users` 是本进程见过消息的用户数。

## 配置（环境变量）

| 变量 | 默认值 | 说明 |
|---|---|---|
| `AGENT_WEBHOOK_URL` | **必填** | agent 的消息 webhook |
| `PORT` | `8787` | 网关 API 端口（只监听 127.0.0.1） |
| `WEBHOOK_TIMEOUT_MS` | `60000` | 等 agent 响应的超时 |
| `TYPING_KEEPALIVE_MS` | `5000` | 等待期间 typing 保活间隔 |
| `CREDENTIALS_DIR` | `./.credentials` | 登录凭证目录 |

## 常见问题

- **想强制重新登录**：删掉 `.credentials/` 目录再启动。
- **/send 一直 409**：对方需要先给 bot 发过至少一条消息；且 context_token 只存内存，网关重启后失效。
- **8787 被占用**：`PORT=8888 npm start`（py 版同理），或先杀掉占用进程。
- **想接多个 agent**：当前是单默认 agent——所有消息都去一个 webhook。可以在那个 webhook 里自行按前缀/关键词分发给不同 agent（如 `/code xxx` 转给编程 agent）。
- **agent 处理很慢**：默认 60s 超时；期间微信端会一直显示"对方正在输入中"（每 5s 保活）。超时后用户收到"agent 无响应"。

## 文档

- 设计 spec：`docs/superpowers/specs/2026-07-19-wechat-gateway-design.md`
- 实现计划：`docs/superpowers/plans/2026-07-19-wechat-agent-gateway.md`

## 当前范围（MVP）

文本消息（含语音转写直通）、单默认 agent、typing 状态、长回复按语义边界分片发送、终端二维码登录。不含：图片/文件/视频消息、语音发送、多 agent 路由、流式回复、鉴权（仅监听 127.0.0.1）。
