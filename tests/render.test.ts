import { test } from "node:test";
import assert from "node:assert/strict";
import type { TextStreamPart, ToolSet } from "ai";
import { renderChunk } from "../src/render.js";

function render(chunk: unknown) {
  const out = { stdout: "", stderr: "" };
  renderChunk(chunk as TextStreamPart<ToolSet>, {
    stdout: (s) => (out.stdout += s),
    stderr: (s) => (out.stderr += s),
  });
  return out;
}

test("writes text deltas to stdout only", () => {
  assert.deepEqual(render({ type: "text-delta", id: "1", text: "hello" }), { stdout: "hello", stderr: "" });
});

test("writes tool calls to stderr with JSON input", () => {
  const out = render({ type: "tool-call", toolCallId: "c1", toolName: "read", input: { path: "a.ts" } });
  assert.equal(out.stdout, "");
  assert.equal(out.stderr, '\n[tool] read({"path":"a.ts"})\n');
});

test("truncates string tool results to 100 chars on stderr", () => {
  const out = render({ type: "tool-result", toolCallId: "c1", toolName: "bash", input: {}, output: "x".repeat(150) });
  assert.equal(out.stdout, "");
  assert.equal(out.stderr, `  -> ${"x".repeat(100)}\n`);
});

test("JSON-encodes non-string tool results before truncating", () => {
  const out = render({ type: "tool-result", toolCallId: "c1", toolName: "grep", input: {}, output: { matches: 2 } });
  assert.equal(out.stderr, '  -> {"matches":2}\n');
});

test("shows tool errors on stderr", () => {
  const out = render({ type: "tool-error", toolCallId: "c1", toolName: "edit", input: {}, error: new Error("no match") });
  assert.equal(out.stdout, "");
  assert.equal(out.stderr, "  !! no match\n");
});

test("ignores other chunk types", () => {
  assert.deepEqual(render({ type: "start-step" }), { stdout: "", stderr: "" });
});
