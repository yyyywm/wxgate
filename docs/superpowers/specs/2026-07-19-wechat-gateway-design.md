# WeChat Agent Gateway — MVP 设计文档

日期：2026-07-19
状态：已确认

## 1. 背景与目标

基于微信 iLink Bot API（`https://ilinkai.weixin.qq.com`，微信 ClawBot 功能的 HTTP/JSON 协议）实现一个最小网关，让用户的所有 agent 通过统一的本地 HTTP 接口接入微信。

参考资料：

- https://www.wechatbot.dev/en
- https://www.wechatbot.dev/en/protocol
- https://github.com/epiral/weixin-bot

### 协议要点（来自参考文档）

- 扫码登录：`GET /get_bot_qrcode?bot_type=3` → 轮询 `GET /get_qrcode_status` → 获得 `bot_token` + `baseurl`
- 收消息：`POST /getupdates` 长轮询（服务器 hold 约 35s），`get_updates_buf` 为不透明游标
- 发消息：`POST /sendmessage`，必须携带从入站消息获取的 `context_token`
- Typing：`POST /getconfig` 拿 `typing_ticket`（缓存约 24h）→ `POST /sendtyping`（status 1=开始，2=停止）
- 会话过期：`errcode: -14`，需重新扫码
- 以上全部由 SDK 自动处理（context_token 缓存、重登录、凭证持久化），网关不直接实现协议

## 2. 已确认的关键决策

| 决策点 | 结论 |
|---|---|
| 接入形态 | 本地网关服务：单进程持有微信登录态，暴露本地 HTTP API，agent 通过 webhook 收消息、调 API 发消息 |
| 技术栈 | Node.js（TypeScript + `@pinixai/weixin-bot`）和 Python（`weixin-bot-sdk`）各实现一套，行为一致、契约相同 |
| 消息路由 | 单默认 agent：所有微信消息转发给一个启动时配置的 agent webhook |
| 消息类型 | 纯文本 + typing 状态；媒体消息收到时回复"暂不支持该消息类型" |

## 3. 总体架构

```
微信用户 ←→ iLink API ←→ [Gateway 进程: SDK + 本地 HTTP 服务] ←HTTP→ Agent
```

- `gateway-node/`：TypeScript 实现
- `gateway-py/`：Python 实现
- 两个网关是薄壳：SDK 负责全部协议细节，网关只做消息转发与 HTTP 暴露
- 只监听 127.0.0.1，不做鉴权

## 4. Agent 接口契约（两语言共用）

### 4.1 消息推送：网关 → agent

收到微信文本消息时，网关向配置的 `AGENT_WEBHOOK_URL` 发起：

```
POST {AGENT_WEBHOOK_URL}
Content-Type: application/json

{
  "msg_id": "string",
  "user_id": "string",
  "user_name": "string",
  "text": "string",
  "ts": 1721376000
}
```

agent 同步响应：

```json
{ "reply": "要回复给微信用户的文本" }
```

- 响应 200 且含非空 `reply` → 网关调用 `bot.reply()` 发回微信
- 响应 200 但无 `reply` / 空 `reply` → 不回复
- 非 200、超时（默认 60s，可配置）、连接失败 → 取消 typing，回复固定文案"agent 无响应，请稍后再试"

### 4.2 主动发消息：agent → 网关

```
POST /send
{ "user_id": "string", "text": "string" }
```

- 成功：200 `{ "ok": true }`
- 该 user 无缓存 context_token（从未说过话）：409 `{ "ok": false, "error": "no context_token for user" }`

### 4.3 健康检查

```
GET /health
{ "ok": true, "logged_in": true, "cached_users": 3 }
```

- `logged_in: false` 表示会话过期（-14），等待重新扫码

## 5. 消息流

1. SDK `onMessage` 收到文本消息
2. `dispatcher` 调 `bot.sendTyping(user_id)`
3. 调 agent webhook（超时 60s）；等待期间每 5s 重发一次 typing（status=1）作为 keepalive（协议要求）
4. 拿到 reply → `bot.reply(msg, text)`（SDK 自动注入 context_token 并取消 typing）
5. 异常路径 → `bot.stopTyping(user_id)` + 错误文案回复
6. 媒体消息 → 直接回复"暂不支持该消息类型"

## 6. 组件划分（每个网关 4 个模块）

| 模块 | 职责 | 依赖 |
|---|---|---|
| `config` | 读取环境变量：端口、`AGENT_WEBHOOK_URL`、凭证目录、webhook 超时 | 无 |
| `bot` | 封装 SDK：login、onMessage、reply、sendTyping、stopTyping、send、登录状态查询 | SDK |
| `dispatcher` | typing 生命周期管理、调 agent webhook、超时与错误处理 | bot、config |
| `server` | 本地 HTTP 服务：`POST /send`、`GET /health` | bot、config |

## 7. 错误处理

- `errcode: -14`（会话过期）：SDK 自动触发重新扫码登录；`/health` 的 `logged_in` 变为 false
- 凭证持久化在本地目录（默认 `./.credentials`），重启免扫码
- webhook 超时/失败：见 4.1
- SDK 长轮询内部错误：SDK 自带重试；网关进程崩溃由用户自行重启（MVP 不做进程守护）

## 8. 配置项

| 环境变量 | 默认值 | 说明 |
|---|---|---|
| `PORT` | `8787` | 本地 HTTP 服务端口 |
| `AGENT_WEBHOOK_URL` | 必填 | 默认 agent 的消息 webhook |
| `WEBHOOK_TIMEOUT_MS` | `60000` | webhook 调用超时 |
| `CREDENTIALS_DIR` | `./.credentials` | 登录凭证存储目录 |

## 9. 测试

- 单元测试：用 mock SDK 测 `dispatcher`（typing 开始/停止、reply 透传、超时分支、webhook 报错分支、空 reply 不回复）
- 单元测试：`POST /send` 的有/无 context_token 两个分支（mock bot 层）
- 契约一致性：手工用同一个 echo agent 分别对接两个网关验证行为一致
- 不做 iLink 真实接口的自动化集成测试（依赖扫码登录）

## 10. 明确排除（YAGNI）

- 媒体消息（图片/文件/语音）收发
- 多 agent 路由（前缀路由、会话绑定）
- 消息队列、流式回复（GENERATING）
- HTTP 鉴权（仅监听 127.0.0.1）
- 进程守护 / 自动重启
