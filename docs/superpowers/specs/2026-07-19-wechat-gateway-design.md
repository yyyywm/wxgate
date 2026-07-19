# WeChat Agent Gateway — MVP 设计文档

日期：2026-07-19（当日更新：SDK 迁移至 `@wechatbot/wechatbot`，移除 Python 实现）
状态：已确认

## 1. 背景与目标

基于微信 iLink Bot API（`https://ilinkai.weixin.qq.com`，微信 ClawBot 功能的 HTTP/JSON 协议）实现一个最小网关，让用户的所有 agent 通过统一的本地 HTTP 接口接入微信。

参考资料：

- https://www.wechatbot.dev/en
- https://www.wechatbot.dev/en/protocol
- https://github.com/corespeed-io/wechatbot

### 协议要点（来自参考文档）

- 扫码登录：`GET /get_bot_qrcode?bot_type=3` → 轮询 `GET /get_qrcode_status` → 获得 `bot_token` + `baseurl`
- 收消息：`POST /getupdates` 长轮询（服务器 hold 约 35s），`get_updates_buf` 为不透明游标
- 发消息：`POST /sendmessage`，必须携带从入站消息获取的 `context_token`
- Typing：`POST /getconfig` 拿 `typing_ticket`（缓存约 24h）→ `POST /sendtyping`（status 1=开始，2=停止）
- 会话过期：`errcode: -14`，需重新扫码
- 以上全部由 SDK 自动处理（context_token 缓存、重登录、凭证持久化），网关不直接实现协议

### SDK 源码核实的事实（2026-07-19，`@wechatbot/wechatbot@2.2.0`）

- 存储后端可插拔：网关用 `storage: "file"` + `storageDir`（目录，默认 `~/.wechatbot`）；每个 key 一个 JSON 文件：`credentials.json`、`cursor.json`、`context_tokens.json`、`typing_tickets.json`
- **context_token 跨重启持久化**（`context_tokens.json`），网关重启后 `/send` 不再失效
- 消息对象字段：`msg.userId`、`msg.text`、`msg.type`、`msg.timestamp`（Date）；`msg.raw` 保留协议原始字段（snake_case），消息 id 只能从 `raw.message_id`（number，可选）取
- **协议没有用户昵称字段**（只有 user id）
- 消息类型：`msg.type` ∈ `text | image | voice | file | video`；voice 有转写时 `msg.text` 为转写文本，否则为 `[voice]` 占位
- `bot.send()` 在无缓存 context_token 时抛 `NoContextError`（"No context_token cached for user ..."）；空文本抛"Message text cannot be empty"；`sendTyping` 无 token 时静默返回（debug 日志）
- `reply()` 自动注入 context_token 并取消 typing；typing ticket 获取与缓存由 SDK 内部处理
- 长文本由 SDK 在 2000 字符处按自然边界自动分片（`sender` 内置 `chunkText`），网关无需自己切
- 登录走 `loginCallbacks`：`onQrUrl(url)`（拿到二维码 URL，应用层负责渲染）、`onScanned`、`onExpired`（自动重新获取）
- 会话过期（-14）由 SDK 自动重新登录（再次走 QR 流程）
- 支持图片/文件/视频/语音收发与 CDN 加密（MVP 未启用，留作扩展）

## 2. 已确认的关键决策

| 决策点 | 结论 |
|---|---|
| 接入形态 | 本地网关服务：单进程持有微信登录态，暴露本地 HTTP API，agent 通过 webhook 收消息、调 API 发消息 |
| 技术栈 | Node.js（TypeScript + `@wechatbot/wechatbot`）单一实现（原 Python 实现已删除：双实现契约相同、维护成本翻倍；Python 版依赖第三方移植 SDK，二维码登录靠拦截 stderr，脆弱） |
| 消息路由 | 单默认 agent：所有微信消息转发给一个启动时配置的 agent webhook |
| 消息类型 | 纯文本 + 语音（voice 消息有转写文本时按文本处理，SDK 已归一化到 `msg.text`；无转写的 `[voice]` 占位按不支持处理）+ typing 状态；图片/文件/视频回复"暂不支持该消息类型" |
| 长回复 | 超过 2000 字符由 SDK 按自然边界自动分片发送，网关直接整段 `bot.reply()` |
| 登录体验 | SDK `onQrUrl` 回调拿到登录 URL，网关用 qrcode-terminal 在终端渲染二维码 |

## 3. 总体架构

```
微信用户 ←→ iLink API ←→ [Gateway 进程: SDK + 本地 HTTP 服务] ←HTTP→ Agent
```

- `gateway-node/`：TypeScript 实现（唯一实现）
- 网关是薄壳：SDK 负责全部协议细节，网关只做消息转发与 HTTP 暴露
- 只监听 127.0.0.1，不做鉴权

## 4. Agent 接口契约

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

- 响应 200 且含非空 `reply` → 网关调用 `bot.reply()` 发回微信（SDK 自动分片）
- 响应 200 但无 `reply` / 空 `reply` → 不回复
- 非 200、超时（默认 60s，可配置）、连接失败 → 取消 typing，回复固定文案"agent 无响应，请稍后再试"

### 4.2 主动发消息：agent → 网关

```
POST /send
{ "user_id": "string", "text": "string" }
```

- 成功：200 `{ "ok": true }`
- 该 user 无缓存 context_token（从未说过话）：409 `{ "ok": false, "error": "no context_token for user" }`（context_token 已持久化，网关重启不影响）
- 非法 JSON：400 `{ "ok": false, "error": "invalid json" }`；body 非对象或缺字段/空文本：400 `{ "ok": false, "error": "user_id and text are required" }`（空文本经 SDK 报错路径时为 `text cannot be empty`）
- 其他 SDK 错误：500 `{ "ok": false, "error": "<message>" }`
- 未知路径：404 `{ "ok": false, "error": "not found" }`
- 注：409/400 的判定依赖 SDK 错误消息子串（"No context_token cached" / "cannot be empty"），SDK 升级时需复核该约定

### 4.3 健康检查

```
GET /health
{ "ok": true, "logged_in": true, "cached_users": 3 }
```

- `logged_in` 以"凭证文件（`{CREDENTIALS_DIR}/credentials.json`）是否存在"为代理指标
- `cached_users` 为本进程运行期间见过消息的 user 数

## 5. 消息流

1. SDK `onMessage` 收到消息
2. 判定消息类型：`text`，或 `voice` 且有转写文本（`msg.text !== "[voice]"`）→ 按文本流程处理；其他类型（含无转写的 voice）→ 回复"暂不支持该消息类型"
3. `dispatcher` 调 `bot.sendTyping(user_id)`
4. 调 agent webhook（超时 60s）；等待期间每 5s 重发一次 typing（status=1）作为 keepalive（协议要求）
5. 拿到 reply → 直接 `bot.reply(msg, reply)`（SDK 自动注入 context_token、按 2000 字自然边界分片、取消 typing）
6. 异常路径 → `bot.stopTyping(user_id)` + 错误文案回复；webhook 与微信侧发送的错误日志均带 `user_id` 上下文

## 6. 组件划分

| 模块 | 职责 | 依赖 |
|---|---|---|
| `config` | 读取环境变量：端口、`AGENT_WEBHOOK_URL`、凭证目录、webhook 超时 | 无 |
| `bot` | 封装 SDK：创建实例（存储目录、登录回调），定义 `BotLike` 最小接口便于测试替身 | SDK、qrcode |
| `qrcode` | `onQrUrl` 回调里在终端渲染登录二维码 | qrcode-terminal |
| `dispatcher` | typing 生命周期管理、调 agent webhook、超时与错误处理 | bot、webhook、config |
| `webhook` | 调 agent webhook 的 HTTP 客户端（超时、reply 提取） | 无 |
| `server` | 本地 HTTP 服务：`POST /send`、`GET /health` | bot、config |

## 7. 错误处理

- `errcode: -14`（会话过期）：SDK 自动重新登录（再次走 QR 流程，经 `onQrUrl` 渲染新二维码）；`/health` 的 `logged_in` 通过凭证文件是否存在间接反映
- 凭证与 context_token 持久化在本地目录（默认 `./.credentials`），重启免扫码、/send 不失效
- webhook 超时/失败：见 4.1
- SDK 长轮询内部错误：SDK 自带重试；网关进程崩溃由用户自行重启（MVP 不做进程守护）

## 8. 配置项

| 环境变量 | 默认值 | 说明 |
|---|---|---|
| `PORT` | `8787` | 本地 HTTP 服务端口 |
| `AGENT_WEBHOOK_URL` | 必填 | 默认 agent 的消息 webhook |
| `WEBHOOK_TIMEOUT_MS` | `60000` | webhook 调用超时 |
| `TYPING_KEEPALIVE_MS` | `5000` | 等待 webhook 期间 typing 保活间隔 |
| `CREDENTIALS_DIR` | `./.credentials` | 登录凭证存储目录（作为 SDK 的 `storageDir`，内含 `credentials.json` / `context_tokens.json` 等） |

## 9. 测试

- 单元测试：用 mock SDK 测 `dispatcher`（typing 开始/停止、reply 透传、超时分支、webhook 报错分支、空 reply 不回复）
- 单元测试：`POST /send` 的有/无 context_token 两个分支（mock bot 层）
- 长文本分片由 SDK 负责并有其自身测试覆盖，网关不再重复测试
- 不做 iLink 真实接口的自动化集成测试（依赖扫码登录）

## 10. 明确排除（YAGNI）

- 图片/文件/视频消息收发；语音发送（语音接收的转写文本已按文本处理）——SDK 已具备能力，启用时只需扩展 dispatcher 与契约
- 多 agent 路由（前缀路由、会话绑定）
- 消息队列、流式回复（GENERATING，协议实测微信客户端不渲染更新）
- HTTP 鉴权（仅监听 127.0.0.1）
- 进程守护 / 自动重启
