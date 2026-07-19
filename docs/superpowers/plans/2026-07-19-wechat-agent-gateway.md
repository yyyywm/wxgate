# WeChat Agent Gateway 实现计划

> **⚠️ 历史文档（2026-07-19 当日已偏离）：** 本计划已执行完毕，但其后发生了两项变更——(1) `gateway-py/` Python 实现已删除，仅保留 Node.js 实现；(2) SDK 已从 `@pinixai/weixin-bot` 迁移至 `@wechatbot/wechatbot`（分片、QR 回调、context_token 持久化均由新 SDK 内置，`chunk` 模块已删）。当前事实以 spec 为准：`docs/superpowers/specs/2026-07-19-wechat-gateway-design.md`。

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 实现两个行为一致的微信网关（Node.js + Python），把 iLink Bot SDK 封装成本地 HTTP 接口，让任意 agent 通过 webhook 收发微信消息。

**Architecture:** 单进程网关 = SDK 薄封装（bot）+ 消息分发器（dispatcher：typing 生命周期 + webhook 调用 + 超时）+ 本地 HTTP 服务（server：/send、/health）+ 配置（config）。所有微信消息转发给启动时配置的单默认 agent webhook。契约与字段定义见 spec：`docs/superpowers/specs/2026-07-19-wechat-gateway-design.md`。

**Tech Stack:**
- `gateway-node/`：Node.js >= 22.6（内置 type stripping，无构建步骤）、TypeScript、`@pinixai/weixin-bot@^1.2.0`、`node:http` + 全局 `fetch`（零额外运行时依赖）、`node:test`
- `gateway-py/`：Python >= 3.11、`weixin-bot-sdk>=0.2.0`、`aiohttp`（HTTP 服务 + webhook 客户端）、pytest + pytest-asyncio

**关键 SDK 事实（已核实源码，计划中的代码以此为准）：**
- Node 消息对象 camelCase（`msg.userId` / `msg.text` / `msg.type` / `msg.raw.message_id`）；Python 全 snake_case（`msg.user_id` / `msg.raw["message_id"]`）
- `msg.type` ∈ `text | image | voice | file | video`；无昵称字段
- `send()` 无缓存 context_token 时抛错（消息含 "No cached context token"）；空文本抛错（含 "cannot be empty"）；`stopTyping` 无 token 时静默
- `reply()` 自动取消 typing；凭证参数为 `tokenPath` / `token_path`（完整文件路径）
- Python `bot.run()` 同步阻塞 → HTTP 服务必须跑在独立线程；Node `bot.run()` 返回 Promise

---

### Task 1: gateway-node 脚手架 + config 模块

**Files:**
- Create: `gateway-node/package.json`
- Create: `gateway-node/tsconfig.json`
- Create: `gateway-node/src/config.ts`
- Create: `.gitignore`
- Test: `gateway-node/tests/config.test.ts`

- [ ] **Step 1: 写脚手架文件**

`gateway-node/package.json`：

```json
{
  "name": "wxgate-node",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "engines": { "node": ">=22.6" },
  "scripts": {
    "start": "node --experimental-strip-types src/main.ts",
    "test": "node --experimental-strip-types --test tests/**/*.test.ts",
    "typecheck": "tsc --noEmit",
    "postinstall": "cd node_modules/@pinixai/weixin-bot && node ../../typescript/lib/tsc.js"
  },
  "dependencies": {
    "@pinixai/weixin-bot": "1.2.0"
  },
  "devDependencies": {
    "@types/node": "^22.0.0",
    "typescript": "^5.5.0"
  }
}
```

`gateway-node/tsconfig.json`：

```json
{
  "compilerOptions": {
    "target": "es2022",
    "module": "nodenext",
    "moduleResolution": "nodenext",
    "allowImportingTsExtensions": true,
    "noEmit": true,
    "strict": true,
    "types": ["node"]
  },
  "include": ["src", "tests"]
}
```

`.gitignore`（仓库根目录）：

```
node_modules/
__pycache__/
.venv/
.credentials/
*.pyc
```

- [ ] **Step 2: 写失败测试**

`gateway-node/tests/config.test.ts`：

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../src/config.ts";

test("loadConfig uses defaults", () => {
  const config = loadConfig({ AGENT_WEBHOOK_URL: "http://127.0.0.1:9000/webhook" });
  assert.equal(config.port, 8787);
  assert.equal(config.webhookTimeoutMs, 60000);
  assert.equal(config.credentialsDir, "./.credentials");
  assert.equal(config.typingKeepaliveMs, 5000);
});

test("loadConfig throws without AGENT_WEBHOOK_URL", () => {
  assert.throws(() => loadConfig({}), /AGENT_WEBHOOK_URL is required/);
});

test("loadConfig reads overrides", () => {
  const config = loadConfig({
    AGENT_WEBHOOK_URL: "http://a/b",
    PORT: "9999",
    WEBHOOK_TIMEOUT_MS: "3000",
    CREDENTIALS_DIR: "/tmp/creds",
    TYPING_KEEPALIVE_MS: "1000",
  });
  assert.equal(config.port, 9999);
  assert.equal(config.agentWebhookUrl, "http://a/b");
  assert.equal(config.webhookTimeoutMs, 3000);
  assert.equal(config.credentialsDir, "/tmp/creds");
  assert.equal(config.typingKeepaliveMs, 1000);
});
```

- [ ] **Step 3: 跑测试确认失败**

Run: `cd gateway-node && npm install && npm test`
Expected: FAIL（`Cannot find module '../src/config.ts'`）

- [ ] **Step 4: 写最小实现**

`gateway-node/src/config.ts`：

```ts
export interface Config {
  port: number;
  agentWebhookUrl: string;
  webhookTimeoutMs: number;
  credentialsDir: string;
  typingKeepaliveMs: number;
}

function parseNumber(value: string | undefined, fallback: number, name: string): number {
  const num = Number(value ?? fallback);
  if (!Number.isFinite(num)) {
    throw new Error(`${name} must be a number, got: ${value}`);
  }
  return num;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const agentWebhookUrl = env.AGENT_WEBHOOK_URL;
  if (!agentWebhookUrl) {
    throw new Error("AGENT_WEBHOOK_URL is required");
  }
  return {
    port: parseNumber(env.PORT, 8787, "PORT"),
    agentWebhookUrl,
    webhookTimeoutMs: parseNumber(env.WEBHOOK_TIMEOUT_MS, 60_000, "WEBHOOK_TIMEOUT_MS"),
    credentialsDir: env.CREDENTIALS_DIR ?? "./.credentials",
    typingKeepaliveMs: parseNumber(env.TYPING_KEEPALIVE_MS, 5_000, "TYPING_KEEPALIVE_MS"),
  };
}
```

- [ ] **Step 5: 跑测试确认通过**

Run: `cd gateway-node && npm test && npm run typecheck`
Expected: 3 个测试 PASS，typecheck 无错误

- [ ] **Step 6: Commit**

```bash
git add gateway-node .gitignore
git commit -m "feat(node): scaffold gateway-node with config module"
```

---

### Task 2: gateway-node webhook 客户端

**Files:**
- Create: `gateway-node/src/webhook.ts`
- Create: `gateway-node/tests/helpers.ts`
- Test: `gateway-node/tests/webhook.test.ts`

- [ ] **Step 1: 写失败测试**

`gateway-node/tests/helpers.ts`：

```ts
import type http from "node:http";

export async function withListeningServer(
  server: http.Server,
  fn: (baseUrl: string) => Promise<void>,
): Promise<void> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("server has no address");
  try {
    await fn(`http://127.0.0.1:${address.port}`);
  } finally {
    server.close();
  }
}
```

`gateway-node/tests/webhook.test.ts`：

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { callAgentWebhook } from "../src/webhook.ts";
import { withListeningServer } from "./helpers.ts";

const payload = { msg_id: "42", user_id: "u1", text: "hi", ts: 1721376000 };

test("returns reply string from 200 response", async () => {
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      assert.equal(req.method, "POST");
      const received = JSON.parse(body);
      assert.deepEqual(received, payload);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ reply: `Echo: ${received.text}` }));
    });
  });
  await withListeningServer(server, async (url) => {
    const reply = await callAgentWebhook(url, payload, 5000);
    assert.equal(reply, "Echo: hi");
  });
});

test("returns null when reply is missing or empty", async () => {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({}));
  });
  await withListeningServer(server, async (url) => {
    assert.equal(await callAgentWebhook(url, payload, 5000), null);
  });
});

test("throws on non-200 response", async () => {
  const server = http.createServer((_req, res) => {
    res.writeHead(500);
    res.end();
  });
  await withListeningServer(server, async (url) => {
    await assert.rejects(callAgentWebhook(url, payload, 5000), /500/);
  });
});

test("throws on timeout", async () => {
  const server = http.createServer(() => {
    // never respond
  });
  await withListeningServer(server, async (url) => {
    await assert.rejects(callAgentWebhook(url, payload, 100));
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd gateway-node && npm test`
Expected: FAIL（`Cannot find module '../src/webhook.ts'`）

- [ ] **Step 3: 写最小实现**

`gateway-node/src/webhook.ts`：

```ts
export interface WebhookPayload {
  msg_id: string;
  user_id: string;
  text: string;
  ts: number;
}

export async function callAgentWebhook(
  url: string,
  payload: WebhookPayload,
  timeoutMs: number,
): Promise<string | null> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`agent webhook returned ${res.status}`);
  }
  const body = (await res.json()) as { reply?: unknown };
  return typeof body.reply === "string" && body.reply.length > 0 ? body.reply : null;
}
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd gateway-node && npm test && npm run typecheck`
Expected: 全部 PASS

- [ ] **Step 5: Commit**

```bash
git add gateway-node/src/webhook.ts gateway-node/tests/
git commit -m "feat(node): add agent webhook client"
```

---

### Task 3: gateway-node dispatcher

**Files:**
- Create: `gateway-node/src/bot.ts`（只含接口定义，adapter 在 Task 5）
- Create: `gateway-node/src/dispatcher.ts`
- Test: `gateway-node/tests/dispatcher.test.ts`

- [ ] **Step 1: 写接口定义**

`gateway-node/src/bot.ts`：

```ts
/** SDK 归一化消息的最小结构（WeixinBot 的 IncomingMessage 结构上兼容） */
export interface IncomingMessageLike {
  userId: string;
  text: string;
  type: string;
  raw: { message_id?: number };
}

/** 网关依赖的 bot 最小接口，便于测试替身 */
export interface BotLike {
  sendTyping(userId: string): Promise<void>;
  stopTyping(userId: string): Promise<void>;
  reply(msg: IncomingMessageLike, text: string): Promise<void>;
  send(userId: string, text: string): Promise<void>;
}
```

- [ ] **Step 2: 写失败测试**

`gateway-node/tests/dispatcher.test.ts`：

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { BotLike, IncomingMessageLike } from "../src/bot.ts";
import { createDispatcher } from "../src/dispatcher.ts";
import { withListeningServer } from "./helpers.ts";

class FakeBot implements BotLike {
  calls: string[] = [];
  replies: string[] = [];
  async sendTyping(userId: string): Promise<void> { this.calls.push(`typing:${userId}`); }
  async stopTyping(userId: string): Promise<void> { this.calls.push(`stop:${userId}`); }
  async reply(_msg: IncomingMessageLike, text: string): Promise<void> {
    this.calls.push("reply");
    this.replies.push(text);
  }
  async send(userId: string, text: string): Promise<void> { this.calls.push(`send:${userId}:${text}`); }
}

function textMsg(text = "hi"): IncomingMessageLike {
  return { userId: "u1", text, type: "text", raw: { message_id: 42 } };
}

const opts = { webhookTimeoutMs: 2000, typingKeepaliveMs: 10 };

function respondWith(responseBody: object): http.Server {
  return http.createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(responseBody));
  });
}

test("media message gets unsupported reply, no typing, no webhook", async () => {
  const bot = new FakeBot();
  const dispatcher = createDispatcher(bot, { ...opts, agentWebhookUrl: "http://127.0.0.1:1" });
  await dispatcher.handleMessage({ userId: "u1", text: "[image]", type: "image", raw: { message_id: 1 } });
  assert.deepEqual(bot.replies, ["暂不支持该消息类型"]);
  assert.deepEqual(bot.calls, ["reply"]);
});

test("text message: typing starts, webhook called, reply sent without stopTyping", async () => {
  const bot = new FakeBot();
  const server = respondWith({ reply: "pong" });
  let dispatcher!: ReturnType<typeof createDispatcher>;
  await withListeningServer(server, async (url) => {
    dispatcher = createDispatcher(bot, { ...opts, agentWebhookUrl: url });
    await dispatcher.handleMessage(textMsg());
  });
  assert.deepEqual(bot.replies, ["pong"]);
  assert.ok(bot.calls.includes("typing:u1"));
  assert.ok(!bot.calls.includes("stop:u1")); // reply 自动取消 typing
  assert.ok(dispatcher.seenUsers.has("u1"));
});

test("empty reply: stopTyping called, nothing replied", async () => {
  const bot = new FakeBot();
  const server = respondWith({});
  await withListeningServer(server, async (url) => {
    const dispatcher = createDispatcher(bot, { ...opts, agentWebhookUrl: url });
    await dispatcher.handleMessage(textMsg());
  });
  assert.deepEqual(bot.replies, []);
  assert.ok(bot.calls.includes("stop:u1"));
});

test("webhook failure: stopTyping + fixed error reply", async () => {
  const bot = new FakeBot();
  // 端口 1 不可连接 → 连接失败分支
  const dispatcher = createDispatcher(bot, { ...opts, agentWebhookUrl: "http://127.0.0.1:1" });
  await dispatcher.handleMessage(textMsg());
  assert.deepEqual(bot.replies, ["agent 无响应，请稍后再试"]);
  assert.ok(bot.calls.includes("stop:u1"));
});

test("typing keepalive fires while waiting for webhook", async () => {
  const bot = new FakeBot();
  const server = http.createServer((_req, res) => {
    setTimeout(() => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ reply: "slow" }));
    }, 60);
  });
  await withListeningServer(server, async (url) => {
    const dispatcher = createDispatcher(bot, { ...opts, agentWebhookUrl: url });
    await dispatcher.handleMessage(textMsg());
  });
  const typingCalls = bot.calls.filter((c) => c === "typing:u1").length;
  assert.ok(typingCalls >= 2, `expected keepalive typing calls, got ${typingCalls}`);
  assert.deepEqual(bot.replies, ["slow"]);
});

test("wechat reply failure: no agent-down reply, no stopTyping", async () => {
  const bot = new FakeBot();
  bot.failNextReply = true;
  const server = respondWith({ reply: "pong" });
  await withListeningServer(server, async (url) => {
    const dispatcher = createDispatcher(bot, { ...opts, agentWebhookUrl: url });
    await dispatcher.handleMessage(textMsg());
  });
  assert.ok(!bot.replies.includes("agent 无响应，请稍后再试"));
  assert.ok(!bot.calls.includes("stop:u1"));
});
```

（注：FakeBot 需增加 `failNextReply = false` 开关——reply 时若开启则抛错并重置、不记录 calls/replies。该测试在旧实现上必须 RED。）

- [ ] **Step 3: 跑测试确认失败**

Run: `cd gateway-node && npm test`
Expected: FAIL（`Cannot find module '../src/dispatcher.ts'`）

- [ ] **Step 4: 写最小实现**

`gateway-node/src/dispatcher.ts`：

```ts
import type { BotLike, IncomingMessageLike } from "./bot.ts";
import { callAgentWebhook } from "./webhook.ts";

export interface DispatcherOptions {
  agentWebhookUrl: string;
  webhookTimeoutMs: number;
  typingKeepaliveMs: number;
}

const UNSUPPORTED_REPLY = "暂不支持该消息类型";
const AGENT_DOWN_REPLY = "agent 无响应，请稍后再试";

export function createDispatcher(bot: BotLike, opts: DispatcherOptions) {
  const seenUsers = new Set<string>(); // 进程生命周期内增长，供 /health 的 cached_users

  async function handleMessage(msg: IncomingMessageLike): Promise<void> {
    seenUsers.add(msg.userId);
    if (msg.type !== "text") {
      await bot.reply(msg, UNSUPPORTED_REPLY).catch(() => {});
      return;
    }
    await bot.sendTyping(msg.userId).catch(() => {});
    const keepalive = setInterval(() => {
      void bot.sendTyping(msg.userId).catch(() => {});
    }, opts.typingKeepaliveMs);
    try {
      const reply = await callAgentWebhook(
        opts.agentWebhookUrl,
        {
          msg_id: String(msg.raw.message_id ?? ""),
          user_id: msg.userId,
          text: msg.text,
          ts: Math.floor(Date.now() / 1000),
        },
        opts.webhookTimeoutMs,
      );
      if (reply) {
        await bot.reply(msg, reply).catch((err) => {
          console.error("[gateway] wechat reply error:", err);
        }); // reply 自动取消 typing
      } else {
        await bot.stopTyping(msg.userId).catch(() => {});
      }
    } catch (err) {
      console.error("[gateway] agent webhook error:", err);
      await bot.stopTyping(msg.userId).catch(() => {});
      await bot.reply(msg, AGENT_DOWN_REPLY).catch(() => {});
    } finally {
      clearInterval(keepalive);
    }
  }

  return { handleMessage, seenUsers };
}
```

- [ ] **Step 5: 跑测试确认通过**

Run: `cd gateway-node && npm test && npm run typecheck`
Expected: 全部 PASS

- [ ] **Step 6: Commit**

```bash
git add gateway-node/src/bot.ts gateway-node/src/dispatcher.ts gateway-node/tests/dispatcher.test.ts
git commit -m "feat(node): add dispatcher with typing lifecycle and webhook dispatch"
```

---

### Task 4: gateway-node HTTP 服务（/send、/health）

**Files:**
- Create: `gateway-node/src/server.ts`
- Test: `gateway-node/tests/server.test.ts`

- [ ] **Step 1: 写失败测试**

`gateway-node/tests/server.test.ts`：

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import type { BotLike, IncomingMessageLike } from "../src/bot.ts";
import { createServer } from "../src/server.ts";
import { withListeningServer } from "./helpers.ts";

class FakeBot implements BotLike {
  sent: Array<{ userId: string; text: string }> = [];
  failWith: Error | null = null;
  async sendTyping(_userId: string): Promise<void> {}
  async stopTyping(_userId: string): Promise<void> {}
  async reply(_msg: IncomingMessageLike, _text: string): Promise<void> {}
  async send(userId: string, text: string): Promise<void> {
    if (this.failWith) throw this.failWith;
    this.sent.push({ userId, text });
  }
}

const serverOpts = { credentialsDir: "/nonexistent-gateway-test-dir", seenUsers: new Set(["u1", "u2"]) };

test("GET /health returns ok, logged_in false (no credentials file), cached_users", async () => {
  const server = createServer(new FakeBot(), serverOpts);
  await withListeningServer(server, async (url) => {
    const res = await fetch(`${url}/health`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true, logged_in: false, cached_users: 2 });
  });
});

test("POST /send ok", async () => {
  const bot = new FakeBot();
  const server = createServer(bot, serverOpts);
  await withListeningServer(server, async (url) => {
    const res = await fetch(`${url}/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ user_id: "u1", text: "hello" }),
    });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true });
    assert.deepEqual(bot.sent, [{ userId: "u1", text: "hello" }]);
  });
});

test("POST /send without context_token returns 409", async () => {
  const bot = new FakeBot();
  bot.failWith = new Error("No cached context token for user u9. Reply to an incoming message first.");
  const server = createServer(bot, serverOpts);
  await withListeningServer(server, async (url) => {
    const res = await fetch(`${url}/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ user_id: "u9", text: "hello" }),
    });
    assert.equal(res.status, 409);
    assert.deepEqual(await res.json(), { ok: false, error: "no context_token for user" });
  });
});

test("POST /send with missing fields returns 400", async () => {
  const server = createServer(new FakeBot(), serverOpts);
  await withListeningServer(server, async (url) => {
    const res = await fetch(`${url}/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ user_id: "u1" }),
    });
    assert.equal(res.status, 400);
  });
});

test("POST /send with null body returns 400 and server stays alive", async () => {
  const server = createServer(new FakeBot(), serverOpts);
  await withListeningServer(server, async (url) => {
    const res = await fetch(`${url}/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "null",
    });
    assert.equal(res.status, 400);
    const health = await fetch(`${url}/health`);
    assert.equal(health.status, 200);
  });
});

test("unknown path returns 404", async () => {
  const server = createServer(new FakeBot(), serverOpts);
  await withListeningServer(server, async (url) => {
    const res = await fetch(`${url}/nope`);
    assert.equal(res.status, 404);
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd gateway-node && npm test`
Expected: FAIL（`Cannot find module '../src/server.ts'`）

- [ ] **Step 3: 写最小实现**

`gateway-node/src/server.ts`：

```ts
import http from "node:http";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { BotLike } from "./bot.ts";

export interface ServerOptions {
  credentialsDir: string;
  seenUsers: Set<string>;
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => resolve(body));
    req.on("error", reject);
  });
}

function sendJson(res: http.ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(data));
}

export function createServer(bot: BotLike, opts: ServerOptions): http.Server {
  return http.createServer(async (req, res) => {
    if (req.method === "GET" && req.url === "/health") {
      sendJson(res, 200, {
        ok: true,
        logged_in: existsSync(join(opts.credentialsDir, "credentials.json")),
        cached_users: opts.seenUsers.size,
      });
      return;
    }
    if (req.method === "POST" && req.url === "/send") {
      let parsed: { user_id?: unknown; text?: unknown };
      try {
        parsed = JSON.parse(await readBody(req));
      } catch {
        sendJson(res, 400, { ok: false, error: "invalid json" });
        return;
      }
      if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
        sendJson(res, 400, { ok: false, error: "user_id and text are required" });
        return;
      }
      if (typeof parsed.user_id !== "string" || !parsed.user_id ||
          typeof parsed.text !== "string" || !parsed.text) {
        sendJson(res, 400, { ok: false, error: "user_id and text are required" });
        return;
      }
      try {
        await bot.send(parsed.user_id, parsed.text);
        sendJson(res, 200, { ok: true });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (message.includes("No cached context token")) {
          sendJson(res, 409, { ok: false, error: "no context_token for user" });
        } else if (message.includes("cannot be empty")) {
          sendJson(res, 400, { ok: false, error: "text cannot be empty" });
        } else {
          sendJson(res, 500, { ok: false, error: message });
        }
      }
      return;
    }
    sendJson(res, 404, { ok: false, error: "not found" });
  });
}
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd gateway-node && npm test && npm run typecheck`
Expected: 全部 PASS

- [ ] **Step 5: Commit**

```bash
git add gateway-node/src/server.ts gateway-node/tests/server.test.ts
git commit -m "feat(node): add local HTTP server with /send and /health"
```

---

### Task 5: gateway-node bot adapter + main 入口 + README

**Files:**
- Modify: `gateway-node/src/bot.ts`（追加 createBot）
- Create: `gateway-node/src/main.ts`
- Create: `gateway-node/README.md`

说明：adapter 和 main 是对 SDK 的薄封装，依赖真实扫码登录，不写单元测试（spec §9）；靠 Task 11 的手工契约验证覆盖。

- [ ] **Step 1: 追加 bot adapter**

在 `gateway-node/src/bot.ts` 末尾追加：

```ts
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { WeixinBot } from "@pinixai/weixin-bot";

/** 创建真实 SDK 实例（WeixinBot 的方法签名与 BotLike 结构兼容） */
export function createBot(credentialsDir: string): WeixinBot {
  mkdirSync(credentialsDir, { recursive: true });
  return new WeixinBot({ tokenPath: join(credentialsDir, "credentials.json") });
}
```

- [ ] **Step 2: 写 main.ts**

`gateway-node/src/main.ts`：

```ts
import { loadConfig } from "./config.ts";
import { createBot } from "./bot.ts";
import { createDispatcher } from "./dispatcher.ts";
import { createServer } from "./server.ts";

const config = loadConfig();
const bot = createBot(config.credentialsDir);
const dispatcher = createDispatcher(bot, config);

bot.onMessage((msg) => dispatcher.handleMessage(msg));

createServer(bot, { credentialsDir: config.credentialsDir, seenUsers: dispatcher.seenUsers })
  .listen(config.port, "127.0.0.1", () => {
    console.log(`[gateway] listening on 127.0.0.1:${config.port}`);
  });

await bot.login();
await bot.run();
```

- [ ] **Step 3: 验证 typecheck 通过、进程可启动到登录环节**

Run: `cd gateway-node && npm run typecheck`
Expected: 无错误

Run: `cd gateway-node && AGENT_WEBHOOK_URL=http://127.0.0.1:9000/webhook timeout 15 npm start`
Expected: 输出 `[gateway] listening on 127.0.0.1:8787`，随后 SDK 在 stderr 打印二维码 URL（`get_bot_qrcode` 需要网络可达 ilinkai.weixin.qq.com；若无网络，看到 SDK 报错也算到达登录环节）。Ctrl+C / timeout 结束。

- [ ] **Step 4: 写 README**

`gateway-node/README.md`：

```markdown
# gateway-node

微信 iLink Bot 网关（Node.js 版）。契约见 `../docs/superpowers/specs/2026-07-19-wechat-gateway-design.md`。

## 运行

要求 Node.js >= 22.6。

```bash
npm install
export AGENT_WEBHOOK_URL=http://127.0.0.1:9000/webhook
npm start   # 首次运行扫码登录；凭证保存在 ./.credentials/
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
```

- [ ] **Step 5: Commit**

```bash
git add gateway-node/src/bot.ts gateway-node/src/main.ts gateway-node/README.md
git commit -m "feat(node): wire bot adapter and main entrypoint"
```

---

### Task 6: gateway-py 脚手架 + config 模块

**Files:**
- Create: `gateway-py/pyproject.toml`
- Create: `gateway-py/gateway/__init__.py`（空文件）
- Create: `gateway-py/gateway/config.py`
- Test: `gateway-py/tests/test_config.py`

- [ ] **Step 1: 写脚手架文件**

`gateway-py/pyproject.toml`：

```toml
[project]
name = "wxgate-py"
version = "0.1.0"
requires-python = ">=3.11"
dependencies = [
    "weixin-bot-sdk>=0.2.0",
    "aiohttp>=3.9",
]

[project.optional-dependencies]
dev = [
    "pytest>=8",
    "pytest-asyncio>=0.23",
]

[build-system]
requires = ["setuptools>=68"]
build-backend = "setuptools.build_meta"

[tool.setuptools]
packages = ["gateway"]

[tool.pytest.ini_options]
asyncio_mode = "auto"
```

`gateway-py/gateway/__init__.py`：空文件。

- [ ] **Step 2: 写失败测试**

`gateway-py/tests/test_config.py`：

```python
import pytest

from gateway.config import load_config


def test_load_config_uses_defaults():
    config = load_config({"AGENT_WEBHOOK_URL": "http://127.0.0.1:9000/webhook"})
    assert config.port == 8787
    assert config.webhook_timeout_ms == 60000
    assert config.credentials_dir == "./.credentials"
    assert config.typing_keepalive_ms == 5000


def test_load_config_requires_webhook_url():
    with pytest.raises(ValueError, match="AGENT_WEBHOOK_URL is required"):
        load_config({})


def test_load_config_reads_overrides():
    config = load_config({
        "AGENT_WEBHOOK_URL": "http://a/b",
        "PORT": "9999",
        "WEBHOOK_TIMEOUT_MS": "3000",
        "CREDENTIALS_DIR": "/tmp/creds",
        "TYPING_KEEPALIVE_MS": "1000",
    })
    assert config.port == 9999
    assert config.agent_webhook_url == "http://a/b"
    assert config.webhook_timeout_ms == 3000
    assert config.credentials_dir == "/tmp/creds"
    assert config.typing_keepalive_ms == 1000
```

- [ ] **Step 3: 跑测试确认失败**

Run: `cd gateway-py && conda activate web && pip install -e ".[dev]" && python -m pytest tests/ -v`
（使用 conda `web` 环境，要求 Python >= 3.11）
Expected: FAIL（`ModuleNotFoundError: No module named 'gateway.config'`）

- [ ] **Step 4: 写最小实现**

`gateway-py/gateway/config.py`：

```python
import os
from dataclasses import dataclass


@dataclass(frozen=True)
class Config:
    port: int
    agent_webhook_url: str
    webhook_timeout_ms: int
    credentials_dir: str
    typing_keepalive_ms: int


def load_config(env: dict[str, str] | None = None) -> Config:
    env = os.environ if env is None else env
    url = env.get("AGENT_WEBHOOK_URL")
    if not url:
        raise ValueError("AGENT_WEBHOOK_URL is required")
    return Config(
        port=int(env.get("PORT", "8787")),
        agent_webhook_url=url,
        webhook_timeout_ms=int(env.get("WEBHOOK_TIMEOUT_MS", "60000")),
        credentials_dir=env.get("CREDENTIALS_DIR", "./.credentials"),
        typing_keepalive_ms=int(env.get("TYPING_KEEPALIVE_MS", "5000")),
    )
```

- [ ] **Step 5: 跑测试确认通过**

Run: `cd gateway-py && python -m pytest tests/ -v`
Expected: 3 个测试 PASS

- [ ] **Step 6: Commit**

```bash
git add gateway-py
git commit -m "feat(py): scaffold gateway-py with config module"
```

---

### Task 7: gateway-py webhook 客户端

**Files:**
- Create: `gateway-py/gateway/webhook.py`
- Test: `gateway-py/tests/test_webhook.py`

- [ ] **Step 1: 写失败测试**

`gateway-py/tests/test_webhook.py`：

```python
import asyncio

import pytest
from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer

from gateway.webhook import call_agent_webhook

PAYLOAD = {"msg_id": "42", "user_id": "u1", "text": "hi", "ts": 1721376000}


def make_client(app: web.Application) -> TestClient:
    return TestClient(TestServer(app))


async def test_returns_reply_string():
    async def handler(request: web.Request) -> web.Response:
        body = await request.json()
        assert body == PAYLOAD
        return web.json_response({"reply": f"Echo: {body['text']}"})

    app = web.Application()
    app.router.add_post("/webhook", handler)
    async with make_client(app) as client:
        url = str(client.make_url("/webhook"))
        assert await call_agent_webhook(url, PAYLOAD, 5000) == "Echo: hi"


async def test_returns_none_when_reply_missing_or_empty():
    async def handler(_request: web.Request) -> web.Response:
        return web.json_response({})

    app = web.Application()
    app.router.add_post("/webhook", handler)
    async with make_client(app) as client:
        url = str(client.make_url("/webhook"))
        assert await call_agent_webhook(url, PAYLOAD, 5000) is None


async def test_returns_none_for_non_dict_json_body():
    async def handler(_request: web.Request) -> web.Response:
        return web.json_response([])

    app = web.Application()
    app.router.add_post("/webhook", handler)
    async with make_client(app) as client:
        url = str(client.make_url("/webhook"))
        assert await call_agent_webhook(url, PAYLOAD, 5000) is None


async def test_raises_on_non_200():
    async def handler(_request: web.Request) -> web.Response:
        return web.Response(status=500)

    app = web.Application()
    app.router.add_post("/webhook", handler)
    async with make_client(app) as client:
        url = str(client.make_url("/webhook"))
        with pytest.raises(RuntimeError, match="500"):
            await call_agent_webhook(url, PAYLOAD, 5000)


async def test_raises_on_timeout():
    async def handler(_request: web.Request) -> web.Response:
        await asyncio.sleep(1)
        return web.json_response({"reply": "too late"})

    app = web.Application()
    app.router.add_post("/webhook", handler)
    async with make_client(app) as client:
        url = str(client.make_url("/webhook"))
        with pytest.raises(Exception):
            await call_agent_webhook(url, PAYLOAD, 100)
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd gateway-py && python -m pytest tests/ -v`
Expected: FAIL（`ModuleNotFoundError: No module named 'gateway.webhook'`）

- [ ] **Step 3: 写最小实现**

`gateway-py/gateway/webhook.py`：

```python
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
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd gateway-py && python -m pytest tests/ -v`
Expected: 全部 PASS

- [ ] **Step 5: Commit**

```bash
git add gateway-py/gateway/webhook.py gateway-py/tests/test_webhook.py
git commit -m "feat(py): add agent webhook client"
```

---

### Task 8: gateway-py dispatcher

**Files:**
- Create: `gateway-py/gateway/bot.py`（只含 Protocol 定义，factory 在 Task 10）
- Create: `gateway-py/gateway/dispatcher.py`
- Test: `gateway-py/tests/test_dispatcher.py`

- [ ] **Step 1: 写接口定义**

`gateway-py/gateway/bot.py`：

```python
from typing import Any, Protocol


class BotLike(Protocol):
    """网关依赖的 bot 最小接口，便于测试替身。"""

    async def send_typing(self, user_id: str) -> None: ...
    async def stop_typing(self, user_id: str) -> None: ...
    async def reply(self, msg: Any, text: str) -> None: ...
    async def send(self, user_id: str, text: str) -> None: ...
```

- [ ] **Step 2: 写失败测试**

`gateway-py/tests/test_dispatcher.py`：

```python
import asyncio

from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer

from gateway.dispatcher import create_dispatcher

OPTS = {"webhook_timeout_ms": 2000, "typing_keepalive_ms": 10}


class FakeMsg:
    def __init__(self, text: str = "hi", type: str = "text"):
        self.user_id = "u1"
        self.text = text
        self.type = type
        self.raw = {"message_id": 42}


class FakeBot:
    def __init__(self):
        self.calls: list[str] = []
        self.replies: list[str] = []
        self.fail_next_reply = False

    async def send_typing(self, user_id: str) -> None:
        self.calls.append(f"typing:{user_id}")

    async def stop_typing(self, user_id: str) -> None:
        self.calls.append(f"stop:{user_id}")

    async def reply(self, _msg, text: str) -> None:
        if self.fail_next_reply:
            self.fail_next_reply = False
            raise RuntimeError("wechat send failed")
        self.calls.append("reply")
        self.replies.append(text)

    async def send(self, user_id: str, text: str) -> None:
        self.calls.append(f"send:{user_id}:{text}")


async def post_json(request: web.Request) -> web.Response:
    body = await request.json()
    request.app["received"].append(body)
    return web.json_response(request.app["response"])


def make_agent_app(response: dict) -> web.Application:
    app = web.Application()
    app["response"] = response
    app["received"] = []
    app.router.add_post("/webhook", post_json)
    return app


async def test_media_message_gets_unsupported_reply():
    bot = FakeBot()
    dispatcher = create_dispatcher(bot, agent_webhook_url="http://127.0.0.1:1", **OPTS)
    await dispatcher.handle_message(FakeMsg(text="[image]", type="image"))
    assert bot.replies == ["暂不支持该消息类型"]
    assert bot.calls == ["reply"]


async def test_text_message_typing_then_reply_without_stop():
    bot = FakeBot()
    app = make_agent_app({"reply": "pong"})
    async with TestClient(TestServer(app)) as client:
        dispatcher = create_dispatcher(bot, agent_webhook_url=str(client.make_url("/webhook")), **OPTS)
        await dispatcher.handle_message(FakeMsg())
        assert app["received"][0]["user_id"] == "u1"
        assert app["received"][0]["msg_id"] == "42"
    assert bot.replies == ["pong"]
    assert "typing:u1" in bot.calls
    assert "stop:u1" not in bot.calls  # reply 自动取消 typing
    assert "u1" in dispatcher.seen_users


async def test_empty_reply_stops_typing_without_reply():
    bot = FakeBot()
    app = make_agent_app({})
    async with TestClient(TestServer(app)) as client:
        dispatcher = create_dispatcher(bot, agent_webhook_url=str(client.make_url("/webhook")), **OPTS)
        await dispatcher.handle_message(FakeMsg())
    assert bot.replies == []
    assert "stop:u1" in bot.calls


async def test_webhook_failure_stops_typing_and_replies_error():
    bot = FakeBot()
    # 端口 1 不可连接 → 连接失败分支
    dispatcher = create_dispatcher(bot, agent_webhook_url="http://127.0.0.1:1", **OPTS)
    await dispatcher.handle_message(FakeMsg())
    assert bot.replies == ["agent 无响应，请稍后再试"]
    assert "stop:u1" in bot.calls


async def test_typing_keepalive_fires_while_waiting():
    bot = FakeBot()

    async def slow_handler(_request: web.Request) -> web.Response:
        await asyncio.sleep(0.06)
        return web.json_response({"reply": "slow"})

    app = web.Application()
    app.router.add_post("/webhook", slow_handler)
    async with TestClient(TestServer(app)) as client:
        dispatcher = create_dispatcher(bot, agent_webhook_url=str(client.make_url("/webhook")), **OPTS)
        await dispatcher.handle_message(FakeMsg())
    typing_calls = bot.calls.count("typing:u1")
    assert typing_calls >= 2, f"expected keepalive typing calls, got {typing_calls}"
    assert bot.replies == ["slow"]


async def test_wechat_reply_failure_no_agent_down_reply():
    bot = FakeBot()
    bot.fail_next_reply = True
    app = make_agent_app({"reply": "pong"})
    async with TestClient(TestServer(app)) as client:
        dispatcher = create_dispatcher(bot, agent_webhook_url=str(client.make_url("/webhook")), **OPTS)
        await dispatcher.handle_message(FakeMsg())
    assert "agent 无响应，请稍后再试" not in bot.replies
    assert "stop:u1" not in bot.calls
```

- [ ] **Step 3: 跑测试确认失败**

Run: `cd gateway-py && python -m pytest tests/ -v`
Expected: FAIL（`ModuleNotFoundError: No module named 'gateway.dispatcher'`）

- [ ] **Step 4: 写最小实现**

`gateway-py/gateway/dispatcher.py`：

```python
import asyncio
import sys
import time
from typing import Any, Awaitable

from .bot import BotLike
from .webhook import call_agent_webhook

UNSUPPORTED_REPLY = "暂不支持该消息类型"
AGENT_DOWN_REPLY = "agent 无响应，请稍后再试"


async def _swallow(coro: Awaitable[Any]) -> None:
    try:
        await coro
    except Exception:
        pass


class Dispatcher:
    def __init__(self, bot: BotLike, *, agent_webhook_url: str,
                 webhook_timeout_ms: int, typing_keepalive_ms: int):
        self.bot = bot
        self.agent_webhook_url = agent_webhook_url
        self.webhook_timeout_ms = webhook_timeout_ms
        self.typing_keepalive_ms = typing_keepalive_ms
        self.seen_users: set[str] = set()  # 进程生命周期内增长，供 /health 的 cached_users

    async def handle_message(self, msg: Any) -> None:
        self.seen_users.add(msg.user_id)
        if msg.type != "text":
            await _swallow(self.bot.reply(msg, UNSUPPORTED_REPLY))
            return
        await _swallow(self.bot.send_typing(msg.user_id))
        keepalive = asyncio.create_task(self._typing_keepalive(msg.user_id))
        try:
            reply = await call_agent_webhook(self.agent_webhook_url, {
                "msg_id": str(msg.raw.get("message_id", "")),
                "user_id": msg.user_id,
                "text": msg.text,
                "ts": int(time.time()),
            }, self.webhook_timeout_ms)
        except Exception as exc:
            print(f"[gateway] agent webhook error: {exc}", file=sys.stderr)
            await _swallow(self.bot.stop_typing(msg.user_id))
            await _swallow(self.bot.reply(msg, AGENT_DOWN_REPLY))
        else:
            if reply:
                try:
                    await self.bot.reply(msg, reply)  # reply 自动取消 typing
                except Exception as exc:
                    # 微信侧发送失败不能误报为 agent 无响应
                    print(f"[gateway] wechat reply error: {exc}", file=sys.stderr)
            else:
                await _swallow(self.bot.stop_typing(msg.user_id))
        finally:
            keepalive.cancel()

    async def _typing_keepalive(self, user_id: str) -> None:
        while True:
            await asyncio.sleep(self.typing_keepalive_ms / 1000)
            await _swallow(self.bot.send_typing(user_id))


def create_dispatcher(bot: BotLike, *, agent_webhook_url: str,
                      webhook_timeout_ms: int, typing_keepalive_ms: int) -> Dispatcher:
    return Dispatcher(bot, agent_webhook_url=agent_webhook_url,
                      webhook_timeout_ms=webhook_timeout_ms,
                      typing_keepalive_ms=typing_keepalive_ms)
```

- [ ] **Step 5: 跑测试确认通过**

Run: `cd gateway-py && python -m pytest tests/ -v`
Expected: 全部 PASS

- [ ] **Step 6: Commit**

```bash
git add gateway-py/gateway/bot.py gateway-py/gateway/dispatcher.py gateway-py/tests/test_dispatcher.py
git commit -m "feat(py): add dispatcher with typing lifecycle and webhook dispatch"
```

---

### Task 9: gateway-py HTTP 服务（/send、/health）

**Files:**
- Create: `gateway-py/gateway/server.py`
- Test: `gateway-py/tests/test_server.py`

- [ ] **Step 1: 写失败测试**

`gateway-py/tests/test_server.py`：

```python
from aiohttp.test_utils import TestClient, TestServer

from gateway.server import create_app

SERVER_OPTS = {"credentials_dir": "/nonexistent-gateway-test-dir", "seen_users": {"u1", "u2"}}


class FakeBot:
    def __init__(self):
        self.sent: list[tuple[str, str]] = []
        self.fail_with: Exception | None = None

    async def send(self, user_id: str, text: str) -> None:
        if self.fail_with:
            raise self.fail_with
        self.sent.append((user_id, text))


async def test_health():
    app = create_app(FakeBot(), **SERVER_OPTS)
    async with TestClient(TestServer(app)) as client:
        resp = await client.get("/health")
        assert resp.status == 200
        assert await resp.json() == {"ok": True, "logged_in": False, "cached_users": 2}


async def test_send_ok():
    bot = FakeBot()
    app = create_app(bot, **SERVER_OPTS)
    async with TestClient(TestServer(app)) as client:
        resp = await client.post("/send", json={"user_id": "u1", "text": "hello"})
        assert resp.status == 200
        assert await resp.json() == {"ok": True}
        assert bot.sent == [("u1", "hello")]


async def test_send_without_context_token_returns_409():
    bot = FakeBot()
    bot.fail_with = RuntimeError("No cached context token for user u9. Reply to an incoming message first.")
    app = create_app(bot, **SERVER_OPTS)
    async with TestClient(TestServer(app)) as client:
        resp = await client.post("/send", json={"user_id": "u9", "text": "hello"})
        assert resp.status == 409
        assert await resp.json() == {"ok": False, "error": "no context_token for user"}


async def test_send_missing_fields_returns_400():
    app = create_app(FakeBot(), **SERVER_OPTS)
    async with TestClient(TestServer(app)) as client:
        resp = await client.post("/send", json={"user_id": "u1"})
        assert resp.status == 400


async def test_send_non_object_body_returns_400():
    app = create_app(FakeBot(), **SERVER_OPTS)
    async with TestClient(TestServer(app)) as client:
        resp = await client.post("/send", data="null", headers={"Content-Type": "application/json"})
        assert resp.status == 400


async def test_unknown_path_returns_404():
    app = create_app(FakeBot(), **SERVER_OPTS)
    async with TestClient(TestServer(app)) as client:
        resp = await client.get("/nope")
        assert resp.status == 404
        assert await resp.json() == {"ok": False, "error": "not found"}
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd gateway-py && python -m pytest tests/ -v`
Expected: FAIL（`ModuleNotFoundError: No module named 'gateway.server'`）

- [ ] **Step 3: 写最小实现**

`gateway-py/gateway/server.py`：

```python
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
```

（注：`/{tail:.*}` 兜底路由使未知路径也返回 JSON 404，与 node 侧 `not found` 行为一致——aiohttp 默认 404 是 text/plain。）

- [ ] **Step 4: 跑测试确认通过**

Run: `cd gateway-py && python -m pytest tests/ -v`
Expected: 全部 PASS

- [ ] **Step 5: Commit**

```bash
git add gateway-py/gateway/server.py gateway-py/tests/test_server.py
git commit -m "feat(py): add local HTTP server with /send and /health"
```

---

### Task 10: gateway-py bot factory + main 入口 + README

**Files:**
- Modify: `gateway-py/gateway/bot.py`（追加 create_bot）
- Create: `gateway-py/gateway/main.py`
- Create: `gateway-py/README.md`

说明：同 Task 5，薄封装不写单元测试，靠 Task 11 手工验证。关键点：Python `bot.run()` 同步阻塞（内部 `asyncio.run`），所以 aiohttp 服务跑在独立 daemon 线程（`web.run_app` 会自建事件循环）。

- [ ] **Step 1: 追加 bot factory**

在 `gateway-py/gateway/bot.py` 末尾追加：

```python
from pathlib import Path


def create_bot(credentials_dir: str):
    """创建真实 SDK 实例（WeixinBot 满足 BotLike 协议）。"""
    from weixin_bot import WeixinBot

    path = Path(credentials_dir)
    path.mkdir(parents=True, exist_ok=True)
    return WeixinBot(token_path=path / "credentials.json")
```

- [ ] **Step 2: 写 main.py**

`gateway-py/gateway/main.py`：

```python
import threading

from aiohttp import web

from .bot import create_bot
from .config import load_config
from .dispatcher import create_dispatcher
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

    bot.login()
    bot.run()  # 同步阻塞，内部 asyncio.run


if __name__ == "__main__":
    main()
```

- [ ] **Step 3: 验证进程可启动到登录环节**

Run: `cd gateway-py && AGENT_WEBHOOK_URL=http://127.0.0.1:9000/webhook timeout 15 python -m gateway.main`
Expected: 输出 `[gateway] listening on 127.0.0.1:8787`，随后 SDK 在 stderr 打印二维码 URL（无网络时看到 SDK 报错也算到达登录环节）。timeout 结束。

- [ ] **Step 4: 写 README**

`gateway-py/README.md`：

```markdown
# gateway-py

微信 iLink Bot 网关（Python 版）。契约见 `../docs/superpowers/specs/2026-07-19-wechat-gateway-design.md`。

## 运行

要求 Python >= 3.11。

```bash
conda activate web   # conda web 环境，Python >= 3.11
pip install -e ".[dev]"
export AGENT_WEBHOOK_URL=http://127.0.0.1:9000/webhook
python -m gateway.main   # 首次运行扫码登录；凭证保存在 ./.credentials/
```

## 配置

与 gateway-node 相同：`PORT` / `AGENT_WEBHOOK_URL` / `WEBHOOK_TIMEOUT_MS` / `TYPING_KEEPALIVE_MS` / `CREDENTIALS_DIR`。

## 测试

```bash
python -m pytest tests/ -v
```
```

- [ ] **Step 5: Commit**

```bash
git add gateway-py/gateway/bot.py gateway-py/gateway/main.py gateway-py/README.md
git commit -m "feat(py): wire bot factory and main entrypoint"
```

---

### Task 11: echo agent 示例 + 端到端手工契约验证

**Files:**
- Create: `examples/echo_agent.py`

说明：真实扫码登录无法自动化（spec §9），本任务是手工验收步骤，用同一个 echo agent 分别对接两个网关，验证契约行为一致。

- [ ] **Step 1: 写 echo agent**

`examples/echo_agent.py`（依赖 aiohttp，可复用 gateway-py 的 conda web 环境）：

```python
"""最小 echo agent：按契约接收网关 webhook 并同步返回 reply。"""
from aiohttp import web


async def handle(request: web.Request) -> web.Response:
    body = await request.json()
    print(f"[echo-agent] from={body['user_id']} msg_id={body['msg_id']} text={body['text']!r}")
    return web.json_response({"reply": f"Echo: {body['text']}"})


app = web.Application()
app.router.add_post("/webhook", handle)

if __name__ == "__main__":
    web.run_app(app, host="127.0.0.1", port=9000)
```

- [ ] **Step 2: 验收 gateway-node**

1. 终端 A：`cd examples && python echo_agent.py`
2. 终端 B：`cd gateway-node && AGENT_WEBHOOK_URL=http://127.0.0.1:9000/webhook npm start`，微信扫码登录
3. 用微信给 bot 发文本消息
4. 逐项核对：
   - 微信端出现"对方正在输入中"，随后收到 `Echo: <原文>`
   - 终端 A 打印了 `from=` 日志，payload 含 `msg_id` / `user_id` / `text` / `ts` 四个字段
   - `curl http://127.0.0.1:8787/health` 返回 `{"ok":true,"logged_in":true,"cached_users":1}`
   - `curl -X POST http://127.0.0.1:8787/send -H 'Content-Type: application/json' -d '{"user_id":"never-seen","text":"hi"}'` 返回 409
   - 发一张图片 → 收到"暂不支持该消息类型"
   - 停掉 echo agent 再发消息 → 收到"agent 无响应，请稍后再试"（等待至多 60s 超时）

- [ ] **Step 3: 验收 gateway-py**

同 Step 2，把终端 B 换成 `cd gateway-py && AGENT_WEBHOOK_URL=http://127.0.0.1:9000/webhook python -m gateway.main`。所有核对项结果必须与 gateway-node 一致。

- [ ] **Step 4: Commit**

```bash
git add examples/echo_agent.py
git commit -m "feat: add echo agent example for contract verification"
```

---

### Task 12: 根 README

**Files:**
- Create: `README.md`

- [ ] **Step 1: 写根 README**

`README.md`：

```markdown
# wxgate — WeChat Agent Gateway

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

纯文本消息、单默认 agent、typing 状态。不含：媒体消息、多 agent 路由、流式回复、鉴权（仅监听 127.0.0.1）。
```

- [ ] **Step 2: Commit**

```bash
git add README.md
git commit -m "docs: add root README"
```
