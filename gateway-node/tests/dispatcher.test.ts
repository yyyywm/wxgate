import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { BotLike, IncomingMessageLike } from "../src/bot.ts";
import { createDispatcher } from "../src/dispatcher.ts";
import { withListeningServer } from "./helpers.ts";

class FakeBot implements BotLike {
  calls: string[] = [];
  replies: string[] = [];
  failNextReply = false;
  async sendTyping(userId: string): Promise<void> { this.calls.push(`typing:${userId}`); }
  async stopTyping(userId: string): Promise<void> { this.calls.push(`stop:${userId}`); }
  async reply(_msg: IncomingMessageLike, text: string): Promise<void> {
    if (this.failNextReply) {
      this.failNextReply = false;
      throw new Error("wechat send failed");
    }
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

test("voice with transcript: goes through text flow, webhook receives transcript", async () => {
  const bot = new FakeBot();
  let payloadText: string | undefined;
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      payloadText = JSON.parse(body).text;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ reply: "pong" }));
    });
  });
  await withListeningServer(server, async (url) => {
    const dispatcher = createDispatcher(bot, { ...opts, agentWebhookUrl: url });
    await dispatcher.handleMessage({ userId: "u1", text: "你好", type: "voice", raw: { message_id: 7 } });
  });
  assert.equal(payloadText, "你好");
  assert.deepEqual(bot.replies, ["pong"]);
});

test("voice without transcript: unsupported reply, no webhook", async () => {
  const bot = new FakeBot();
  const dispatcher = createDispatcher(bot, { ...opts, agentWebhookUrl: "http://127.0.0.1:1" });
  await dispatcher.handleMessage({ userId: "u1", text: "[voice]", type: "voice", raw: { message_id: 8 } });
  assert.deepEqual(bot.replies, ["暂不支持该消息类型"]);
  assert.deepEqual(bot.calls, ["reply"]);
});

test("long agent reply is chunked at paragraph boundary", async () => {
  const bot = new FakeBot();
  const longReply = "a".repeat(1500) + "\n\n" + "b".repeat(1500);
  const server = respondWith({ reply: longReply });
  await withListeningServer(server, async (url) => {
    const dispatcher = createDispatcher(bot, { ...opts, agentWebhookUrl: url });
    await dispatcher.handleMessage(textMsg());
  });
  assert.equal(bot.replies.length, 2);
  for (const chunk of bot.replies) {
    assert.ok(Array.from(chunk).length <= 2000, `chunk too long: ${Array.from(chunk).length}`);
  }
  assert.equal(bot.replies.join(""), longReply);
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
