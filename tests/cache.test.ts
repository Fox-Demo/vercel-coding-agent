import { test } from "node:test";
import assert from "node:assert/strict";
import type { ModelMessage } from "ai";
import { addCacheControl } from "../src/cache.js";

const ephemeral = { anthropic: { cacheControl: { type: "ephemeral" } } };

test("marks only the first and last messages", () => {
  const messages: ModelMessage[] = [
    { role: "user", content: "first" },
    { role: "assistant", content: "middle" },
    { role: "user", content: "last" },
  ];
  const result = addCacheControl(messages);
  assert.deepEqual(result[0].providerOptions, ephemeral);
  assert.equal(result[1].providerOptions, undefined);
  assert.deepEqual(result[2].providerOptions, ephemeral);
});

test("keeps existing providerOptions and does not mutate the input", () => {
  const messages: ModelMessage[] = [
    { role: "user", content: "only", providerOptions: { openai: { foo: "bar" } } },
  ];
  const result = addCacheControl(messages);
  assert.deepEqual(result[0].providerOptions, { openai: { foo: "bar" }, ...ephemeral });
  assert.deepEqual(messages[0].providerOptions, { openai: { foo: "bar" } });
});

test("returns an empty array unchanged", () => {
  assert.deepEqual(addCacheControl([]), []);
});

test("removes stale markers from middle messages when re-applied across steps", () => {
  // 模擬 AI SDK 把上一步 prepareStep 的輸出接上新訊息後，再跑一次 addCacheControl
  let messages: ModelMessage[] = [{ role: "user", content: "prompt" }];
  for (let step = 0; step < 6; step++) {
    messages = addCacheControl([...addCacheControl(messages), { role: "user", content: `step ${step}` }]);
  }
  const marked = messages.filter((m) => m.providerOptions?.anthropic?.cacheControl);
  assert.equal(marked.length, 2);
  assert.equal(marked[0], messages[0]);
  assert.equal(marked[1], messages.at(-1));
});

test("keeps other anthropic options when removing a stale marker", () => {
  const messages: ModelMessage[] = [
    { role: "user", content: "first" },
    { role: "assistant", content: "middle", providerOptions: { anthropic: { cacheControl: { type: "ephemeral" }, foo: 1 } } },
    { role: "user", content: "last" },
  ];
  assert.deepEqual(addCacheControl(messages)[1].providerOptions, { anthropic: { foo: 1 } });
});
