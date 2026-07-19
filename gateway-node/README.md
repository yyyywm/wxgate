# gateway-node

微信 iLink Bot 网关（Node.js 版）。契约见 `../docs/superpowers/specs/2026-07-19-wechat-gateway-design.md`。

## 运行

要求 Node.js >= 22.6。

```bash
npm install
export AGENT_WEBHOOK_URL=http://127.0.0.1:9000/webhook
npm start   # 首次运行扫码登录（终端直接渲染二维码）；凭证保存在 ./.credentials/
```

## 配置

| 环境变量 | 默认值 | 说明 |
|---|---|---|
| `PORT` | `8787` | 本地 HTTP 端口（只监听 127.0.0.1） |
| `AGENT_WEBHOOK_URL` | 必填 | agent 消息 webhook |
| `WEBHOOK_TIMEOUT_MS` | `60000` | webhook 超时 |
| `TYPING_KEEPALIVE_MS` | `5000` | typing 保活间隔 |
| `CREDENTIALS_DIR` | `./.credentials` | 凭证目录 |

## 测试

```bash
npm test
npm run typecheck
```
