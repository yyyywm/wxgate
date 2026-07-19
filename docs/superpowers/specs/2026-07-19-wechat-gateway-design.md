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

### SDK 源码核实的事实（2026-07-19，`@pinixai/weixin-bot@1.2.0` / `weixin-bot-sdk@0.2.0`）

- 凭证参数是 `tokenPath` / `token_path`（完整文件路径，非目录），默认 `~/.weixin-bot/credentials.json`
- 消息对象字段：Node 归一化对象用 camelCase（`msg.userId`、`msg.text`、`msg.type`、`msg.timestamp`），Python 全 snake_case；`msg.raw` 保留协议原始字段（snake_case）
- **协议没有用户昵称字段**（只有 user id）；**归一化消息没有 id 字段**，消息 id 只能从 `raw.message_id`（number）取
- 消息类型：`msg.type` ∈ `text | image | voice | file | video`
- `bot.send()` / `bot.sendTyping()` 在无缓存 context_token 时**抛异常**（"No cached context token..."）；`stopTyping` 无 token 时静默返回；空文本抛"Message text cannot be empty."
- **没有 `logged_in` 属性或 session 过期事件**；`errcode: -14` 由 SDK 在轮询循环内静默处理（删凭证文件 → 自动重新扫码，二维码 URL 打到 stderr）
- `reply()` 自动取消 typing；typing ticket 获取与缓存由 SDK 内部处理
- Node `run()` 返回 Promise（不 await 即非阻塞）；Python `run()` **同步阻塞**（内部 `asyncio.run`），`stop()` 可跨线程调用
- 长文本由 SDK 硬切 2000 字符分片（非智能断行），MVP 接受此行为
- Node 要求 `>= 22`（ESM、零运行时依赖）；Python 要求 `>= 3.11`（依赖仅 aiohttp）

## 2. 已确认的关键决策

| 决策点 | 结论 |
|---|---|
| 接入形态 | 本地网关服务：单进程持有微信登录态，暴露本地 HTTP API，agent 通过 webhook 收消息、调 API 发消息 |
| 技术栈 | Node.js（TypeScript + `@pinixai/weixin-bot`）和 Python（`weixin-bot-sdk`）各实现一套，行为一致、契约相同 |
| 消息路由 | 单默认 agent：所有微信消息转发给一个启动时配置的 agent webhook |
| 消息类型 | 纯文本 + 语音（voice 消息有转写文本时按文本处理，SDK 已归一化到 `msg.text`；无转写的 `[voice]` 占位按不支持处理）+ typing 状态；图片/文件/视频回复"暂不支持该消息类型" |
| 长回复 | agent 回复超过 2000 字符时，网关在 `\n\n` / `\n` / 空格 边界预切分段发送（SDK 原生为 2000 字符硬切，会切断 markdown/URL） |
| 登录体验 | 启动时拦截 stderr 检测登录 URL 并在终端渲染二维码（SDK 刻意不做 QR 渲染，留给应用层） |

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
  "msg_id": "string（由 raw.message_id 转字符串）",
  "user_id": "string",
  "text": "string",
  "ts": 1721376000
}
```

（协议无用户昵称字段，payload 不含 `user_name`；如未来需要展示名，网关自行维护 user_id → 名称映射。）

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
- 非法 JSON：400 `{ "ok": false, "error": "invalid json" }`；body 非对象或缺字段/空文本：400 `{ "ok": false, "error": "user_id and text are required" }`（空文本经 SDK 报错路径时为 `text cannot be empty`）
- 其他 SDK 错误：500 `{ "ok": false, "error": "<message>" }`
- 未知路径：404 `{ "ok": false, "error": "not found" }`（两语言均为 JSON）
- 注：409/400 的判定依赖 SDK 错误消息子串（"No cached context token" / "cannot be empty"），SDK 已钉定版本（Node 1.2.0 / Python >=0.2.0），SDK 升级时需复核该约定

### 4.3 健康检查

```
GET /health
{ "ok": true, "logged_in": true, "cached_users": 3 }
```

- SDK 无登录状态 API，`logged_in` 以"凭证文件是否存在"为代理指标：SDK 处理 -14 时会删除凭证文件并自动重新扫码，扫码完成后文件重建
- `cached_users` 为本进程运行期间见过消息的 user 数

## 5. 消息流

1. SDK `onMessage` 收到消息
2. 判定消息类型：`text`，或 `voice` 且有转写文本（`msg.text !== "[voice]"`）→ 按文本流程处理；其他类型（含无转写的 voice）→ 回复"暂不支持该消息类型"
3. `dispatcher` 调 `bot.sendTyping(user_id)`
4. 调 agent webhook（超时 60s）；等待期间每 5s 重发一次 typing（status=1）作为 keepalive（协议要求）
5. 拿到 reply → `chunkText(reply)` 按语义边界预切（≤2000 字符/段，优先 `\n\n`，其次 `\n`，再次空格，都不行才硬切）→ 逐段 `bot.reply(msg, chunk)`（SDK 自动注入 context_token 并取消 typing）
6. 异常路径 → `bot.stopTyping(user_id)` + 错误文案回复；webhook 与微信侧发送的错误日志均带 `user_id` 上下文

## 6. 组件划分（每个网关 4 个模块）

| 模块 | 职责 | 依赖 |
|---|---|---|
| `config` | 读取环境变量：端口、`AGENT_WEBHOOK_URL`、凭证目录、webhook 超时 | 无 |
| `bot` | 封装 SDK：login、onMessage、reply、sendTyping、stopTyping、send | SDK |
| `dispatcher` | typing 生命周期管理、调 agent webhook、超时与错误处理 | bot、config |
| `server` | 本地 HTTP 服务：`POST /send`、`GET /health` | bot、config |

## 7. 错误处理

- `errcode: -14`（会话过期）：SDK 在轮询循环内静默处理（清凭证 → 自动重新扫码，新二维码 URL 输出到 stderr）；`/health` 的 `logged_in` 通过凭证文件是否存在间接反映
- 凭证持久化在本地目录（默认 `./.credentials`），重启免扫码
- webhook 超时/失败：见 4.1
- SDK 长轮询内部错误：SDK 自带重试；网关进程崩溃由用户自行重启（MVP 不做进程守护）

## 8. 配置项

| 环境变量 | 默认值 | 说明 |
|---|---|---|
| `PORT` | `8787` | 本地 HTTP 服务端口 |
| `AGENT_WEBHOOK_URL` | 必填 | 默认 agent 的消息 webhook |
| `WEBHOOK_TIMEOUT_MS` | `60000` | webhook 调用超时 |
| `TYPING_KEEPALIVE_MS` | `5000` | 等待 webhook 期间 typing 保活间隔 |
| `CREDENTIALS_DIR` | `./.credentials` | 登录凭证存储目录（传给 SDK 的是 `{dir}/credentials.json` 完整路径） |

## 9. 测试

- 单元测试：用 mock SDK 测 `dispatcher`（typing 开始/停止、reply 透传、超时分支、webhook 报错分支、空 reply 不回复）
- 单元测试：`POST /send` 的有/无 context_token 两个分支（mock bot 层）
- 契约一致性：手工用同一个 echo agent 分别对接两个网关验证行为一致
- 不做 iLink 真实接口的自动化集成测试（依赖扫码登录）

## 10. 明确排除（YAGNI）

- 图片/文件/视频消息收发；语音发送（语音接收的转写文本已按文本处理）
- 多 agent 路由（前缀路由、会话绑定）
- 消息队列、流式回复（GENERATING，协议实测微信客户端不渲染更新）
- HTTP 鉴权（仅监听 127.0.0.1）
- 进程守护 / 自动重启
