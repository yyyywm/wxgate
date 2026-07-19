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
  bot.failWith = new Error("No context_token cached for user u9. A message from this user must be received first.");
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
