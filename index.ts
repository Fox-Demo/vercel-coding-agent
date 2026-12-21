import { ToolLoopAgent, isStepCount } from "ai";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { execSync } from "node:child_process";
import { anthropic } from "@ai-sdk/anthropic";
import { buildSystemPrompt } from "./src/system.js";
import { approvalConfigFromEnv, createApproval } from "./src/approval.js";
import type { Sandbox } from "./src/sandbox.js";
import { createBashTool, createGrepTool, createReadTool } from "./src/tools.js";

const cwd = resolve(process.argv[2] || process.cwd());

// 專案自己的說明（指令、架構、慣例），有 AGENTS.md 才注入 prompt
const agentsPath = join(cwd, "AGENTS.md");
const projectContext = existsSync(agentsPath)
  ? readFileSync(agentsPath, "utf-8")
  : undefined;

// 暫時的本機 Sandbox，下一課（Local Implementation）會搬到獨立檔案
const sandbox: Sandbox = {
  type: "local",
  workingDirectory: cwd,
  readFile: async (path) => readFileSync(resolve(cwd, path), "utf-8"),
  exec: async (command) => {
    try {
      const stdout = execSync(command, {
        cwd,
        encoding: "utf-8",
        timeout: 30_000,
      });
      return { stdout, exitCode: 0 };
    } catch (e: any) {
      return {
        stdout: e.stdout || e.stderr || e.message || "",
        exitCode: e.status ?? 1,
      };
    }
  },
  stop: async () => {},
};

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
