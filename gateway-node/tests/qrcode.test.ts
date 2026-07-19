import { test } from "node:test";
import assert from "node:assert/strict";
import { extractLoginUrl, installQrCodeRenderer } from "../src/qrcode.ts";

const LOGIN_URL = "https://liteapp.weixin.qq.com/q/7GiQu1?qrcode=abc123&bot_type=3";

test("extractLoginUrl returns the URL from the exact SDK log line", () => {
  assert.equal(extractLoginUrl(LOGIN_URL), LOGIN_URL);
  assert.equal(extractLoginUrl(LOGIN_URL + "\n"), LOGIN_URL);
});

test("extractLoginUrl returns the URL embedded in surrounding noise", () => {
  const text = `[sdk] 2026-07-19 info: please scan ${LOGIN_URL} to login (expires soon)`;
  assert.equal(extractLoginUrl(text), LOGIN_URL);
});

test("extractLoginUrl returns null without a login URL", () => {
  assert.equal(extractLoginUrl("https://example.com/qrcode=abc"), null);
  assert.equal(extractLoginUrl("no url at all"), null);
});

test("extractLoginUrl returns null for empty string", () => {
  assert.equal(extractLoginUrl(""), null);
});

test("installQrCodeRenderer is idempotent and passes writes through", () => {
  const realWrite = process.stderr.write;
  const received: string[] = [];
  // Capture wrapper standing in for the "original" stream during this test.
  const counter = ((chunk: any, ...args: any[]) => {
    received.push(String(chunk));
    return true;
  }) as typeof process.stderr.write;
  process.stderr.write = counter;
  try {
    installQrCodeRenderer();
    const afterFirst = process.stderr.write;
    installQrCodeRenderer();
    // Second install must not wrap again.
    assert.equal(process.stderr.write, afterFirst);
    assert.notEqual(afterFirst, counter);

    // A plain chunk reaches the underlying stream exactly once, return value preserved.
    const result = process.stderr.write("plain log line without url");
    assert.deepEqual(received, ["plain log line without url"]);
    assert.equal(result, true);
  } finally {
    process.stderr.write = realWrite;
  }
});
