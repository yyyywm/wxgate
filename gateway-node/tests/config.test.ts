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

test("loadConfig throws on non-numeric numeric env vars", () => {
  assert.throws(
    () => loadConfig({ AGENT_WEBHOOK_URL: "http://a/b", PORT: "abc" }),
    /PORT must be a number, got: abc/,
  );
  assert.throws(
    () => loadConfig({ AGENT_WEBHOOK_URL: "http://a/b", WEBHOOK_TIMEOUT_MS: "soon" }),
    /WEBHOOK_TIMEOUT_MS must be a number/,
  );
});
