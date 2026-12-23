import { test } from "node:test";
import assert from "node:assert/strict";
import { MockLanguageModelV4 } from "ai/test";
import type { LanguageModelV4GenerateResult } from "@ai-sdk/provider";
import type { Sandbox } from "../src/sandbox.js";
import { createGrepTool, createReadTool, createTaskTool } from "../src/tools.js";

const executed: string[] = [];
const sandbox: Sandbox = {
  type: "fake",
  workingDirectory: "/repo",
  readFile: async (path) => {
    if (path === "a.ts") return 'import { z } from "zod";';
    throw new Error(`ENOENT: ${path}`);
  },
  writeFile: async () => {},
  exec: async (command) => {
    executed.push(command);
    return { stdout: "", exitCode: 1 };
  },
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
  const task = createTaskTool(sandbox, parentTools, { explorer: model });
  const out = await task.execute!({ description: "find zod imports", subagentType: "explorer" }, call);

  assert.equal(out, "[Explorer: 2 steps]\na.ts imports zod");
  // explorer 只看得到 read 和 grep
  const offered = model.doGenerateCalls[0].tools?.map((t) => t.name);
  assert.deepEqual(offered?.sort(), ["grep", "read"]);
  // read 的結果真的有回到 explorer
  assert.match(JSON.stringify(model.doGenerateCalls[1].prompt), /import \{ z \} from/);
});

test("task reports an empty explorer response", async () => {
  const model = new MockLanguageModelV4({ doGenerate: [textStep("")] });
  const out = await createTaskTool(sandbox, parentTools, { explorer: model }).execute!(
    { description: "x", subagentType: "explorer" },
    call,
  );
  assert.equal(out, "(no response from explorer)");
});

test("task returns explorer errors as a string instead of throwing", async () => {
  const model = new MockLanguageModelV4({
    doGenerate: async () => {
      throw new Error("rate limited");
    },
  });
  const out = await createTaskTool(sandbox, parentTools, { explorer: model }).execute!(
    { description: "x", subagentType: "explorer" },
    call,
  );
  assert.match(out as string, /^Explorer error: .*rate limited/);
});

const bashStep = (id: string, command: string): LanguageModelV4GenerateResult => ({
  ...toolCallStep,
  content: [{ type: "tool-call", toolCallId: id, toolName: "bash", input: JSON.stringify({ command }) }],
});

test("task executor gets edit and bash with delegated trust and returns its summary", async () => {
  executed.length = 0;
  const explorer = new MockLanguageModelV4({ doGenerate: [textStep("unused")] });
  const executor = new MockLanguageModelV4({
    doGenerate: [bashStep("b1", "npx tsc --noEmit"), bashStep("b2", "rm -rf src"), textStep("tsc ran")],
  });
  const out = await createTaskTool(sandbox, parentTools, { explorer, executor }).execute!(
    { description: "run tsc", subagentType: "executor" },
    call,
  );

  assert.equal(out, "[Executor: 3 steps]\ntsc ran");
  assert.equal(explorer.doGenerateCalls.length, 0);
  const offered = executor.doGenerateCalls[0].tools?.map((t) => t.name);
  assert.deepEqual(offered?.sort(), ["bash", "edit", "grep", "read"]);
  // trust 清單內的指令會跑，清單外的被擋下、不會碰到 sandbox
  assert.deepEqual(executed, ["npx tsc --noEmit"]);
  assert.match(JSON.stringify(executor.doGenerateCalls[2].prompt), /Blocked: \\"rm -rf src\\"/);
});

test("task returns executor errors as a string instead of throwing", async () => {
  const executor = new MockLanguageModelV4({
    doGenerate: async () => {
      throw new Error("overloaded");
    },
  });
  const out = await createTaskTool(sandbox, parentTools, { executor }).execute!(
    { description: "x", subagentType: "executor" },
    call,
  );
  assert.match(out as string, /^Executor error: .*overloaded/);
});
