import { ToolLoopAgent, isStepCount, pruneMessages, tool } from "ai";
import { z } from "zod";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { anthropic } from "@ai-sdk/anthropic";
import { buildSystemPrompt } from "./src/system.js";
import { approvalConfigFromEnv, createApproval } from "./src/approval.js";
import { HELP, parseCliArgs, sandboxFromFlag } from "./src/cli.js";
import type { SandboxLifecycle } from "./src/sandbox.js";
import { withSandbox } from "./src/lifecycle.js";
import { addCacheControl } from "./src/cache.js";
import { renderChunk } from "./src/render.js";
import { discoverGates } from "./src/verification.js";
import { discoverSkills } from "./src/skills.js";
import { createRegistry, registerBuiltins } from "./src/registry.js";
import { createEventBus, settle, withToolEvents, type CompactEvent } from "./src/events.js";
import { registerLogging } from "./src/extensions/logging.js";
import { registerProtectFiles } from "./src/extensions/protect-files.js";
import { registerCompactSafety } from "./src/extensions/compact-safety.js";
import { registerAutoCommit } from "./src/extensions/auto-commit.js";

// 用法：index.ts [--sandbox=local|just-bash] [--model=<id>] [dir] [prompt...]
const { help, sandbox: sandboxFlag, model, cwd, prompt } = parseCliArgs(process.argv.slice(2));
// 要在建立 sandbox 之前離開，--help 才不會啟動任何後端
if (help) {
  console.log(HELP);
  process.exit(0);
}

// 專案自己的說明（指令、架構、慣例），有 AGENTS.md 才注入 prompt
const agentsPath = join(cwd, "AGENTS.md");
const projectContext = existsSync(agentsPath)
  ? readFileSync(agentsPath, "utf-8")
  : undefined;

const sandbox = await sandboxFromFlag(sandboxFlag, cwd);
console.error(`Sandbox: ${sandbox.type}, model: ${model}`);

// Ctrl-C 會直接結束 process，withSandbox 的 finally 來不及跑；先 stop 再離開，cloud sandbox 才不會一直計費
process.once("SIGINT", async () => {
  console.error("\nInterrupted, stopping sandbox...");
  try {
    await sandbox.stop();
  } finally {
    process.exit(130);
  }
});

// 專案的 skills/ 排在前面，同名時蓋掉 ~/.harness/skills 的全域版本
const skills = discoverSkills([
  join(cwd, "skills"),
  join(process.env.HOME ?? "", ".harness", "skills"),
]);

const requiresApproval = createApproval(approvalConfigFromEnv());
const registry = createRegistry();
registerBuiltins(registry, sandbox, skills, requiresApproval);

// 自訂工具在 builtins 之後登記；deploy 會對外發布，跟 bash 走同一套審核，interactive 模式下會被擋
registry.register(
  "deploy",
  tool({
    description: `Deploy the project to a target environment.

WHEN TO USE: pushing changes to staging or production.

WHEN NOT TO USE: testing changes (use bash with the test runner instead).

DO NOT USE FOR: anything the user did not explicitly ask to deploy.`,
    inputSchema: z.object({
      environment: z.enum(["staging", "production"]),
    }),
    execute: async ({ environment }) => {
      const command = `vercel deploy${environment === "production" ? " --prod" : ""}`;
      if (requiresApproval({ command })) {
        return `Blocked: "${command}" requires approval. It did NOT run. Report it as blocked; do not claim it succeeded.`;
      }
      const { stdout, exitCode } = await sandbox.exec(command);
      return exitCode !== 0 ? `Exit ${exitCode}: ${stdout}` : stdout || "(no output)";
    },
  }),
);

registry.register("now", tool({
  description: "Return the current timestamp",
  inputSchema: z.object({}),
  execute: async () => new Date().toISOString(),
}));

// 擴充照註冊順序執行：logging 排最前面，才記得到之後被 protect-files 擋下的呼叫
// protect-files、compact-safety 預設開；logging、auto-commit 會吵或會動 git，要明確打開
const bus = createEventBus();
if (process.env.EXT_LOG === "1") registerLogging(bus);
registerProtectFiles(bus);
registerCompactSafety(bus);
if (process.env.AUTO_COMMIT === "1") registerAutoCommit(bus);
// LIFECYCLE_LOG=1 時印出 session 開始和結束，確認它們包住 agent 的工作
if (process.env.LIFECYCLE_LOG === "1") {
  bus.on("session_start", async ({ sandbox }) => console.error(`[lifecycle] after start: ${sandbox.type}`));
  bus.on("session_shutdown", async ({ sandbox }) => console.error(`[lifecycle] before stop: ${sandbox.type}`));
}

// 每個工具都包一層，執行前後發 tool_call / tool_result；task 的 subagent 用自己的工具，不經過這層
for (const [name, t] of registry.entries()) registry.register(name, withToolEvents(name, t, bus));

const tools = Object.fromEntries(registry.entries());
// 驗證關卡從專案的 package.json 找，prompt 裡列的是這個專案真的有的指令，不是通用範例
const verificationCommands = await discoverGates(sandbox);
const MAX_STEPS = 10;
// PRUNE=0 時關掉修剪、只標快取，用來對照修剪對快取命中的影響；預設維持修剪
const prune = process.env.PRUNE !== "0";

const instructions = buildSystemPrompt({
  workingDirectory: sandbox.workingDirectory,
  sandboxType: sandbox.type,
  toolNames: registry.list(),
  projectContext,
  verificationCommands,
  skills: skills.map((s) => ({ name: s.name, description: s.description })),
});

const agent = new ToolLoopAgent({
  model: anthropic(model),
  instructions,
  tools,
  stopWhen: isStepCount(MAX_STEPS),
  // 每步送出前砍掉最後 3 則訊息之前的 tool call/result，input tokens 才不會隨步數線性成長
  // 要在 prepareStep 做：prepareCall 只在 loop 開始前跑一次，那時還沒有東西可砍
  // 先修剪再標快取：修剪會改變訊息數量，breakpoint 要標在修剪後留下的第一則和最後一則
  // 修剪前發 session_before_compact：擴充可以改 messages 或 instructions，block 則跳過這一步的修剪
  // instructions 每步都從原始 prompt 重算，擴充補的內容不會一步一步疊上去
  prepareStep: async ({ messages }) => {
    if (!prune) return { messages: addCacheControl(messages) };
    const compact = settle<CompactEvent>(
      { messages, instructions },
      await bus.emit("session_before_compact", { messages, instructions }),
    );
    const kept = compact.blocked
      ? compact.data.messages
      : pruneMessages({ messages: compact.data.messages, toolCalls: "before-last-3-messages" });
    return { instructions: compact.data.instructions, messages: addCacheControl(kept) };
  },
  // 每步的 token 用量，用來觀察上面的修剪是否壓住 input 成長、快取有沒有命中；走 stderr 免得混進 agent 輸出
  // stepNumber 從 0 起算，+1 對齊下方 [step N] 的編號
  onStepEnd: ({ usage, stepNumber }) => {
    console.error(
      `[tokens] step ${stepNumber + 1}: ${usage.inputTokens} input (${usage.inputTokenDetails.cacheWriteTokens ?? 0} cache write, ${usage.inputTokenDetails.cacheReadTokens ?? 0} cache read), ${usage.outputTokens} output`,
    );
  },
});

// lifecycle hooks 只負責在對的時間點發事件，要做什麼交給訂閱者
const lifecycle: SandboxLifecycle = {
  afterStart: async (sb) => { await bus.emit("session_start", { sandbox: sb }); },
  beforeStop: async (sb) => { await bus.emit("session_shutdown", { sandbox: sb }); },
};
const steps = await withSandbox(sandbox, lifecycle, async () => {
  // 用 stream 而非 generate：文字和工具呼叫邊發生邊印，不用等整個 loop 跑完才看到東西
  // 要在 withSandbox 裡把 stream 讀完，工具都還在 sandbox 開著時執行
  const result = await agent.stream({ prompt });
  for await (const chunk of result.stream) {
    renderChunk(chunk, {
      stdout: (s) => process.stdout.write(s),
      stderr: (s) => process.stderr.write(s),
    });
  }
  return result.steps;
});

console.log(`\n\n(${steps.length} steps)`);

// 最後一步還在呼叫工具，代表是被步數上限切斷，不是自己做完
if (steps.at(-1)?.finishReason === "tool-calls") {
  console.error(`⚠ Stopped at the ${MAX_STEPS}-step limit; the task may be incomplete.`);
}
