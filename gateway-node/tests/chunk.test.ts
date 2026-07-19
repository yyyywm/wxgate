import { test } from "node:test";
import assert from "node:assert/strict";
import { chunkText } from "../src/chunk.ts";

test("short text: returned as single chunk unchanged", () => {
  const text = "hello world";
  assert.deepEqual(chunkText(text), [text]);
});

test("exactly max length: single chunk", () => {
  const text = "x".repeat(2000);
  assert.deepEqual(chunkText(text), [text]);
});

test("cuts at paragraph boundary, chunks join back to original", () => {
  const text = "a".repeat(1500) + "\n\n" + "b".repeat(1500);
  const chunks = chunkText(text);
  assert.equal(chunks.length, 2);
  assert.ok(chunks[0].endsWith("\n"), `first chunk should end with newline: ...${chunks[0].slice(-5)}`);
  for (const chunk of chunks) {
    assert.ok(Array.from(chunk).length <= 2000);
  }
  assert.equal(chunks.join(""), text);
});

test("no boundary characters: hard cut at max", () => {
  const text = "x".repeat(3000);
  const chunks = chunkText(text);
  assert.equal(chunks.length, 2);
  assert.equal(Array.from(chunks[0]).length, 2000);
  assert.equal(Array.from(chunks[1]).length, 1000);
  assert.equal(chunks.join(""), text);
});

test("emoji surrogate pair is never split", () => {
  const text = "a".repeat(1999) + "😀" + "b".repeat(500);
  const chunks = chunkText(text);
  assert.equal(chunks.join(""), text);
  for (const chunk of chunks) {
    // 若某段以 lone surrogate 结尾，Array.from 重组会与原串不同
    assert.equal(Array.from(chunk).join(""), chunk);
  }
});
