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
