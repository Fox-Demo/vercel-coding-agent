import { test } from "node:test";
import assert from "node:assert/strict";
import { MockLanguageModelV4 } from "ai/test";
import type { LanguageModelV4GenerateResult } from "@ai-sdk/provider";
import type { Sandbox } from "../src/sandbox.js";
import { createGrepTool, createReadTool, createTaskTool } from "../src/tools.js";

const sandbox: Sandbox = {
  type: "fake",
  workingDirectory: "/repo",
  readFile: async (path) => {
    if (path === "a.ts") return 'import { z } from "zod";';
    throw new Error(`ENOENT: ${path}`);
  },
  exec: async () => ({ stdout: "", exitCode: 1 }),
  stop: async () => {},
};
const parentTools = { read: createReadTool(sandbox), grep: createGrepTool(sandbox) };
const call = { toolCallId: "t", messages: [], context: {} };

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};
const toolCallStep: LanguageModelV4GenerateResult = {
  content: [{ type: "tool-call", toolCallId: "c1", toolName: "read", input: '{"path":"a.ts"}' }],
  finishReason: { unified: "tool-calls", raw: undefined },
  usage,
  warnings: [],
};
const textStep = (text: string): LanguageModelV4GenerateResult => ({
  content: text ? [{ type: "text", text }] : [],
  finishReason: { unified: "stop", raw: undefined },
  usage,
  warnings: [],
});

test("task runs a read-only explorer and returns its summary with step count", async () => {
  const model = new MockLanguageModelV4({ doGenerate: [toolCallStep, textStep("a.ts imports zod")] });
  const task = createTaskTool(sandbox, parentTools, model);
  const out = await task.execute!({ description: "find zod imports" }, call);

  assert.equal(out, "[Explorer: 2 steps]\na.ts imports zod");
  // explorer 只看得到 read 和 grep
  const offered = model.doGenerateCalls[0].tools?.map((t) => t.name);
  assert.deepEqual(offered?.sort(), ["grep", "read"]);
  // read 的結果真的有回到 explorer
  assert.match(JSON.stringify(model.doGenerateCalls[1].prompt), /import \{ z \} from/);
});

test("task reports an empty explorer response", async () => {
  const model = new MockLanguageModelV4({ doGenerate: [textStep("")] });
  const out = await createTaskTool(sandbox, parentTools, model).execute!({ description: "x" }, call);
  assert.equal(out, "(no response from subagent)");
});

test("task returns explorer errors as a string instead of throwing", async () => {
  const model = new MockLanguageModelV4({
    doGenerate: async () => {
      throw new Error("rate limited");
    },
  });
  const out = await createTaskTool(sandbox, parentTools, model).execute!({ description: "x" }, call);
  assert.match(out as string, /^Subagent error: .*rate limited/);
});
