import { ToolLoopAgent, isStepCount, pruneMessages } from "ai";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { anthropic } from "@ai-sdk/anthropic";
import { buildSystemPrompt } from "./src/system.js";
import { approvalConfigFromEnv, createApproval } from "./src/approval.js";
import { createJustBashSandbox } from "./src/sandbox-just-bash.js";
import { createLocalSandbox } from "./src/sandbox-local.js";
import type { SandboxLifecycle } from "./src/sandbox.js";
import { withSandbox } from "./src/lifecycle.js";
import { addCacheControl } from "./src/cache.js";
import { discoverGates } from "./src/verification.js";
import {
  createAskUserTool,
  createBashTool,
  createEditTool,
  createGrepTool,
  createReadTool,
  createTaskTool,
  createTodoTool,
} from "./src/tools.js";

const cwd = resolve(process.argv[2] || process.cwd());

// 專案自己的說明（指令、架構、慣例），有 AGENTS.md 才注入 prompt
const agentsPath = join(cwd, "AGENTS.md");
const projectContext = existsSync(agentsPath)
  ? readFileSync(agentsPath, "utf-8")
  : undefined;

// 用 SANDBOX 環境變數切換後端，例：SANDBOX=just-bash
const sandboxType = process.env.SANDBOX || "local";
if (sandboxType !== "local" && sandboxType !== "just-bash") {
  throw new Error(`Unknown SANDBOX "${sandboxType}" (expected local or just-bash)`);
}
const sandbox =
  sandboxType === "just-bash"
    ? await createJustBashSandbox(cwd)
    : createLocalSandbox(cwd);
console.error(`Sandbox: ${sandbox.type}`);

const read = createReadTool(sandbox);
const grep = createGrepTool(sandbox);
const edit = createEditTool(sandbox);
const bash = createBashTool(sandbox, createApproval(approvalConfigFromEnv()));

const task = createTaskTool(sandbox, { read, grep });

const askUser = createAskUserTool();

const todo = createTodoTool();

const tools = { read, grep, edit, bash, task, askUser, todo };
// 驗證關卡從專案的 package.json 找，prompt 裡列的是這個專案真的有的指令，不是通用範例
const verificationCommands = await discoverGates(sandbox);
const MAX_STEPS = 10;
// PRUNE=0 時關掉修剪、只標快取，用來對照修剪對快取命中的影響；預設維持修剪
const prune = process.env.PRUNE !== "0";

const agent = new ToolLoopAgent({
  model: anthropic("claude-haiku-4-5"),
  instructions: buildSystemPrompt({
    workingDirectory: sandbox.workingDirectory,
    sandboxType: sandbox.type,
    toolNames: Object.keys(tools),
    projectContext,
    verificationCommands,
  }),
  tools,
  stopWhen: isStepCount(MAX_STEPS),
  // 每步送出前砍掉最後 3 則訊息之前的 tool call/result，input tokens 才不會隨步數線性成長
  // 要在 prepareStep 做：prepareCall 只在 loop 開始前跑一次，那時還沒有東西可砍
  // 先修剪再標快取：修剪會改變訊息數量，breakpoint 要標在修剪後留下的第一則和最後一則
  prepareStep: ({ messages }) => ({
    messages: addCacheControl(
      prune ? pruneMessages({ messages, toolCalls: "before-last-3-messages" }) : messages,
    ),
  }),
  // 每步的 token 用量，用來觀察上面的修剪是否壓住 input 成長、快取有沒有命中；走 stderr 免得混進 agent 輸出
  // stepNumber 從 0 起算，+1 對齊下方 [step N] 的編號
  onStepEnd: ({ usage, stepNumber }) => {
    console.error(
      `[tokens] step ${stepNumber + 1}: ${usage.inputTokens} input (${usage.inputTokenDetails.cacheWriteTokens ?? 0} cache write, ${usage.inputTokenDetails.cacheReadTokens ?? 0} cache read), ${usage.outputTokens} output`,
    );
  },
});

const prompt = process.argv.slice(3).join(" ") || "Hello!";
// LIFECYCLE_LOG=1 時印出 hook 呼叫，確認它們包住 agent 的工作；預設維持空的 lifecycle
const lifecycle: SandboxLifecycle =
  process.env.LIFECYCLE_LOG === "1"
    ? {
        afterStart: async (sb) => console.error(`[lifecycle] after start: ${sb.type}`),
        beforeStop: async (sb) => console.error(`[lifecycle] before stop: ${sb.type}`),
      }
    : {};
const { text, steps } = await withSandbox(sandbox, lifecycle, async () => {
  const result = await agent.generate({ prompt });
  // 在 sandbox 還開著時印出，log 順序才會反映實際的 afterStart → 工作 → beforeStop
  result.steps.forEach((step, i) => {
    for (const call of step.toolCalls) {
      console.error(`[step ${i + 1}] ${call.toolName}(${JSON.stringify(call.input)})`);
    }
  });
  return result;
});

console.log(text);
console.log(`\n(${steps.length} steps)`);

// 最後一步還在呼叫工具，代表是被步數上限切斷，不是自己做完
if (steps.at(-1)?.finishReason === "tool-calls") {
  console.error(`⚠ Stopped at the ${MAX_STEPS}-step limit; the task may be incomplete.`);
}
