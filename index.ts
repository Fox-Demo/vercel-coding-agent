import { ToolLoopAgent, isStepCount } from "ai";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { anthropic } from "@ai-sdk/anthropic";
import { buildSystemPrompt } from "./src/system.js";
import { approvalConfigFromEnv, createApproval } from "./src/approval.js";
import { createLocalSandbox } from "./src/sandbox-local.js";
import { createBashTool, createGrepTool, createReadTool } from "./src/tools.js";

const cwd = resolve(process.argv[2] || process.cwd());

// 專案自己的說明（指令、架構、慣例），有 AGENTS.md 才注入 prompt
const agentsPath = join(cwd, "AGENTS.md");
const projectContext = existsSync(agentsPath)
  ? readFileSync(agentsPath, "utf-8")
  : undefined;

const sandbox = createLocalSandbox(cwd);
console.error(`Sandbox: ${sandbox.type}`);

const read = createReadTool(sandbox);
const grep = createGrepTool(sandbox);
const bash = createBashTool(sandbox, createApproval(approvalConfigFromEnv()));

const tools = { read, grep, bash };
const MAX_STEPS = 10;

const agent = new ToolLoopAgent({
  model: anthropic("claude-haiku-4-5"),
  instructions: buildSystemPrompt({
    workingDirectory: cwd,
    sandboxType: sandbox.type,
    toolNames: Object.keys(tools),
    projectContext,
  }),
  tools,
  stopWhen: isStepCount(MAX_STEPS),
});

const prompt = process.argv.slice(3).join(" ") || "Hello!";
const { text, steps } = await agent.generate({ prompt });

steps.forEach((step, i) => {
  for (const call of step.toolCalls) {
    console.error(`[step ${i + 1}] ${call.toolName}(${JSON.stringify(call.input)})`);
  }
});

console.log(text);
console.log(`\n(${steps.length} steps)`);

// 最後一步還在呼叫工具，代表是被步數上限切斷，不是自己做完
if (steps.at(-1)?.finishReason === "tool-calls") {
  console.error(`⚠ Stopped at the ${MAX_STEPS}-step limit; the task may be incomplete.`);
}
