import { test } from "node:test";
import assert from "node:assert/strict";
import { renderQr } from "../src/qrcode.ts";

test("renderQr prints a QR code containing block characters", () => {
  const lines: string[] = [];
  const origLog = console.log;
  console.log = (...args: unknown[]) => { lines.push(args.join(" ")); };
  try {
    renderQr("https://liteapp.weixin.qq.com/q/7GiQu1?qrcode=abc123&bot_type=3");
  } finally {
    console.log = origLog;
  }
  const output = lines.join("\n");
  assert.ok(output.includes("请用微信扫描"), "should print scan instruction");
  assert.ok(/[█▀▄]/.test(output), "should render QR with block characters");
});
