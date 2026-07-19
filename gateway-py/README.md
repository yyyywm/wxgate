# gateway-py

微信 iLink Bot 网关（Python 版）。契约见 `../docs/superpowers/specs/2026-07-19-wechat-gateway-design.md`。

## 运行

要求 Python >= 3.11。

```bash
python -m venv .venv && source .venv/Scripts/activate   # POSIX: .venv/bin/activate
pip install -e ".[dev]"
export AGENT_WEBHOOK_URL=http://127.0.0.1:9000/webhook
python -m gateway.main   # 首次运行扫码登录（终端直接渲染二维码）；凭证保存在 ./.credentials/
```

## 配置

与 gateway-node 相同：`PORT` / `AGENT_WEBHOOK_URL` / `WEBHOOK_TIMEOUT_MS` / `TYPING_KEEPALIVE_MS` / `CREDENTIALS_DIR`。

## 测试

```bash
python -m pytest tests/ -v
```
