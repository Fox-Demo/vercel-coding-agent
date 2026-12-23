import { ToolLoopAgent, isStepCount, tool, type LanguageModel } from "ai";
import { anthropic } from "@ai-sdk/anthropic";
import { z } from "zod";
import { resolve } from "node:path";
import { readFileSync } from "node:fs";
import type { Sandbox } from "./sandbox.js";
import { createApproval } from "./approval.js";
import type { Skill } from "./skills.js";

const MAX_LINES = 500;
const MAX_MATCHES = 50;

export function createReadTool(sandbox: Sandbox) {
  return tool({
    description: `Read a file from the project. Returns numbered lines.

WHEN TO USE: viewing file contents, checking configurations, reading source code,
  examining specific lines with offset/limit.

WHEN NOT TO USE: searching for patterns across files (use grep instead).
  Running commands (use bash instead).

DO NOT USE FOR: searching code (use grep), executing commands (use bash),
  listing directories (use bash).

USAGE: path is relative to working directory. offset (1-indexed start line) and
  limit are optional. Output is capped at 500 lines.

EXAMPLES:
  - Read the package manifest: path "package.json"
  - Read lines 40-80 of a file: path "index.ts" offset 40 limit 41`,
    inputSchema: z.object({
      path: z.string().describe("File path relative to working directory"),
      offset: z.number().optional().describe("Start line (1-indexed)"),
      limit: z.number().optional().describe("Max lines to return"),
    }),
    execute: async ({ path: filePath, offset, limit }) => {
      const content = await sandbox.readFile(filePath);
      let lines = content.split("\n");

      if (offset) lines = lines.slice(offset - 1);
      if (limit) lines = lines.slice(0, limit);

      const truncated = lines.length > MAX_LINES;
      if (truncated) lines = lines.slice(0, MAX_LINES);

      const numbered = lines.map((l, i) => `${(offset || 1) + i}: ${l}`);
      return truncated
        ? numbered.join("\n") + `\n... (truncated at ${MAX_LINES} lines)`
        : numbered.join("\n");
    },
  });
}

// 精確字串取代：oldString 不唯一就拒絕，逼 model 多帶上下文，避免改到別處
export function createEditTool(sandbox: Sandbox) {
  return tool({
    description: `Edit a file by replacing an exact string. Returns how many occurrences changed.

WHEN TO USE: changing existing code, fixing a line, renaming within a file,
  updating a config value.

WHEN NOT TO USE: viewing files (use read instead).
  Searching for where to change (use grep instead).

DO NOT USE FOR: creating new files, running commands (use bash).

USAGE: read the file first. oldString must match the file exactly, including
  whitespace and indentation (copy it from read output without the line-number
  prefix). oldString must be unique in the file; include surrounding lines until
  it is, or set replaceAll to change every occurrence.

EXAMPLES:
  - Change a constant: path "src/tools.ts" oldString "const MAX_LINES = 500;" newString "const MAX_LINES = 1000;"
  - Rename everywhere in a file: path "a.ts" oldString "oldName" newString "newName" replaceAll true`,
    inputSchema: z.object({
      path: z.string().describe("File path relative to working directory"),
      oldString: z.string().describe("Exact text to replace"),
      newString: z.string().describe("Text to replace it with"),
      replaceAll: z.boolean().optional().describe("Replace every occurrence (default: false)"),
    }),
    execute: async ({ path: filePath, oldString, newString, replaceAll }) => {
      if (oldString === "") return "Error: oldString is empty.";
      if (oldString === newString) return "Error: oldString and newString are identical.";

      const content = await sandbox.readFile(filePath);
      const count = content.split(oldString).length - 1;
      if (count === 0) return `Error: oldString not found in ${filePath}. Read the file and copy the exact text.`;
      if (count > 1 && !replaceAll) {
        return `Error: oldString matches ${count} times in ${filePath}. Add surrounding lines to make it unique, or set replaceAll.`;
      }

      // 用 split/join 而不是 String.replace，newString 裡的 $& 之類才不會被當成替換樣式
      await sandbox.writeFile(filePath, content.split(oldString).join(newString));
      return `Edited ${filePath}: replaced ${count} occurrence${count === 1 ? "" : "s"}.`;
    },
  });
}

export function createGrepTool(sandbox: Sandbox) {
  return tool({
    description: `Search file contents using regex. Returns matching lines with file paths.

WHEN TO USE: finding patterns across multiple files, locating function definitions,
  searching for imports, finding TODOs or error messages.

WHEN NOT TO USE: reading a known file (use read instead).
  Running commands (use bash instead).

DO NOT USE FOR: reading files (use read), listing directories (use bash),
  running commands (use bash).

USAGE: pattern is an extended regex (grep -E). path defaults to the working directory.
  glob filters by file name (default: all files). node_modules and .git are skipped.
  Results are capped at 50 matches.

EXAMPLES:
  - Find all TODO comments: pattern "TODO" glob "*.ts"
  - Find function definitions: pattern "function \\w+" glob "*.ts"
  - Find imports of a package: pattern "from 'express'" glob "*.ts"`,
    inputSchema: z.object({
      pattern: z.string().describe("Regex pattern to search for"),
      path: z.string().optional().describe("Directory to search (default: working dir)"),
      glob: z.string().optional().describe("File glob filter, e.g. '*.ts'"),
    }),
    execute: async ({ pattern, path: searchPath, glob: globFilter }) => {
      const dir = resolve(sandbox.workingDirectory, searchPath || ".");
      const escapedPattern = pattern.replace(/'/g, `'\\''`);
      const escapedGlob = (globFilter || "*").replace(/'/g, `'\\''`);
      const cmd = `grep -rn --exclude-dir=node_modules --exclude-dir=.git --include='${escapedGlob}' -E '${escapedPattern}' '${dir}' 2>/dev/null`;

      // grep 沒有符合時 exit 1、stdout 為空，一律當成「沒找到」
      const { stdout } = await sandbox.exec(cmd);
      const lines = stdout.trim().split("\n").filter(Boolean);
      if (lines.length === 0) return "No matches found.";

      const truncated = lines.length > MAX_MATCHES;
      const result = truncated ? lines.slice(0, MAX_MATCHES) : lines;
      return truncated
        ? result.join("\n") + `\n... (${lines.length} total, showing first ${MAX_MATCHES})`
        : result.join("\n");
    },
  });
}

export function createBashTool(
  sandbox: Sandbox,
  requiresApproval: (input: { command: string }) => boolean,
) {
  return tool({
    description: `Execute a shell command in the working directory. Returns stdout, or the exit code with output on failure.

WHEN TO USE: listing files and directories, git operations (status, log, diff),
  checking which binaries are installed, counting lines or files.

WHEN NOT TO USE: reading file contents (use read instead).
  Searching for patterns (use grep instead).

DO NOT USE FOR: reading files (use read), searching code (use grep).

USAGE: command is a single shell string, already run in the working directory.
  Do NOT prefix commands with cd. Pipes, redirects, and chaining (|, >, ;, &&)
  require approval, so run one plain command per call.
  Commands not approved by the approval policy are blocked and do NOT run.

EXAMPLES:
  - List files: command "ls -la"
  - Check git status: command "git status"
  - Show recent commits: command "git log --oneline -5"`,
    inputSchema: z.object({
      command: z.string().describe("Shell command to execute"),
    }),
    execute: async ({ command }) => {
      if (requiresApproval({ command })) {
        return `Blocked: "${command}" requires approval. It did NOT run. Report it as blocked; do not claim it succeeded.`;
      }
      const { stdout, exitCode } = await sandbox.exec(command);
      if (exitCode !== 0) return `Exit ${exitCode}: ${stdout}`;
      return stdout || "(no output)";
    },
  });
}

// 不會等使用者回答：印出問題後回一段「等待回覆」的字串，讓 model 停下來把問題交給使用者
export function createAskUserTool() {
  return tool({
    description: `Ask the user a multiple-choice question.

WHEN TO USE: scoping ambiguous tasks, choosing between approaches,
  resolving a missing detail before acting.

WHEN NOT TO USE: you already have enough context to proceed.

DO NOT USE FOR: rhetorical questions or progress updates.`,
    inputSchema: z.object({
      question: z.string().describe("The question to ask the user"),
      options: z
        .array(z.string())
        .min(2)
        .max(4)
        .describe("Two to four options for the user to pick from"),
    }),
    execute: async ({ question, options }) => {
      const formatted = options.map((o, i) => `${i + 1}. ${o}`).join("\n");
      // 走 stderr，跟其他 log 一樣不混進 agent 的最終輸出
      console.error(`\nQuestion: ${question}\n${formatted}\n`);
      return `Asked: "${question}"\nOptions:\n${formatted}\n\n(Awaiting user response.)`;
    },
  });
}

type ParentTools = {
  read: ReturnType<typeof createReadTool>;
  grep: ReturnType<typeof createGrepTool>;
};

// executor 的 bash 只放行驗證用指令；bun run test 是這個專案的驗證步驟（見 AGENTS.md）
const EXECUTOR_TRUST = ["bun run test", "bun run typecheck", "npm test", "npm run build", "npx tsc"];

// 唯讀研究：只拿得到 read 和 grep，用快又便宜的 model
function buildExplorer(
  sandbox: Sandbox,
  parentTools: ParentTools,
  model: LanguageModel = anthropic("claude-haiku-4-5"),
) {
  const maxSteps = 5;
  return new ToolLoopAgent({
    model,
    instructions: `You are an explorer agent. Investigate and report back concisely.
Working directory: ${sandbox.workingDirectory}`,
    tools: { read: parentTools.read, grep: parentTools.grep },
    stopWhen: isStepCount(maxSteps),
  });
}

// 照指令實作：用較強的 model，可以 edit 改檔，bash 走 delegated 模式只信任 EXECUTOR_TRUST
function buildExecutor(
  sandbox: Sandbox,
  parentTools: ParentTools,
  model: LanguageModel = anthropic("claude-sonnet-5"),
) {
  const maxSteps = 15;
  const bash = createBashTool(sandbox, createApproval({ mode: "delegated", trust: EXECUTOR_TRUST }));
  const edit = createEditTool(sandbox);
  return new ToolLoopAgent({
    model,
    instructions: `You are an executor agent. Follow instructions precisely.
Working directory: ${sandbox.workingDirectory}
Do NOT ask questions. Do NOT explore beyond what's needed. Execute the task.`,
    tools: { read: parentTools.read, grep: parentTools.grep, edit, bash },
    stopWhen: isStepCount(maxSteps),
  });
}

// 跑一次 subagent，只把結論回給 parent；失敗也回錯誤字串，不要把 parent 的 loop 炸掉
async function runSubagent(
  role: "explorer" | "executor",
  agent: ReturnType<typeof buildExplorer | typeof buildExecutor>,
  prompt: string,
) {
  const label = role === "explorer" ? "Explorer" : "Executor";
  try {
    const { text, steps } = await agent.generate({ prompt });
    return text ? `[${label}: ${steps.length} steps]\n${text}` : `(no response from ${role})`;
  } catch (e) {
    return `${label} error: ${e instanceof Error ? e.message : String(e)}`;
  }
}

// 只負責路由：依 subagentType 建對應角色的 agent。兩種角色都不問使用者問題，互動只留在 parent
// 每次呼叫都建新的 agent，過程中的 tool call 留在 subagent 裡
export function createTaskTool(
  sandbox: Sandbox,
  parentTools: ParentTools,
  models: { explorer?: LanguageModel; executor?: LanguageModel } = {},
) {
  return tool({
    description: `Delegate work to a subagent.
Explorer (default): read-only research with a fast model. Use for searching across files,
  understanding patterns, and gathering context.
Executor: implementation with a stronger model; can edit files, bash only runs ${EXECUTOR_TRUST.join(", ")}.
  Use for focused changes with explicit instructions and a known verification step.

WHEN TO USE: research across many files (explorer), bulk implementation (executor).

WHEN NOT TO USE: ambiguous requirements (use askUser first),
  architectural decisions (you decide, then delegate precise instructions).

DO NOT USE FOR: single-step tasks you can do directly. Subagents never ask questions.`,
    inputSchema: z.object({
      description: z.string().describe("Task instructions for the subagent"),
      subagentType: z
        .enum(["explorer", "executor"])
        .default("explorer")
        .describe("Subagent role"),
    }),
    execute: async ({ description, subagentType }) => {
      // 直接呼叫 execute 時不會套 zod default，subagentType 可能是 undefined，一律當 explorer
      const role = subagentType === "executor" ? "executor" : "explorer";
      const agent =
        role === "executor"
          ? buildExecutor(sandbox, parentTools, models.executor)
          : buildExplorer(sandbox, parentTools, models.explorer);
      return runSubagent(role, agent, description);
    },
  });
}

type TodoState = "pending" | "in_progress" | "completed";
type TodoItem = { id: number; description: string; state: TodoState };

const TODO_LABELS: Record<TodoState, string> = {
  pending: "[ ]",
  in_progress: "[>]",
  completed: "[x]",
};

// 清單存在 closure 裡，每個 agent 建一份；同一時間只能有一個 in_progress，逼 model 做完一件再開下一件
export function createTodoTool() {
  const items: TodoItem[] = [];
  let nextId = 1;

  const format = () =>
    items.length === 0
      ? "No todos."
      : items.map((t) => `${TODO_LABELS[t.state]} ${t.id}. ${t.description}`).join("\n");

  return tool({
    description: `Track a plan as a todo list. Only ONE item can be in progress at a time.

WHEN TO USE: tasks with 3+ steps, changes across multiple files,
  work where steps depend on each other.

WHEN NOT TO USE: single-file fixes, simple questions, one-command tasks.

DO NOT USE FOR: progress updates to the user, or notes unrelated to the plan.

USAGE: add each step first (description required), then start one item,
  finish it, complete it, and start the next. start is rejected while another
  item is in progress. list shows every item with its state.

EXAMPLES:
  - Add a step: action "add" description "Add todo tool to src/tools.ts"
  - Begin a step: action "start" id 1
  - Finish a step: action "complete" id 1`,
    inputSchema: z.object({
      action: z.enum(["add", "start", "complete", "list"]).describe("What to do"),
      description: z.string().optional().describe("Item description (for add)"),
      id: z.number().optional().describe("Item id (for start and complete)"),
    }),
    execute: async ({ action, description, id }) => {
      if (action === "list") return format();

      if (action === "add") {
        if (!description) return "Error: add requires a description.";
        const item: TodoItem = { id: nextId++, description, state: "pending" };
        items.push(item);
        return `Added ${item.id}. ${item.description}\n\n${format()}`;
      }

      const item = items.find((t) => t.id === id);
      if (!item) return `Error: no todo with id ${id}.`;

      if (action === "start") {
        const active = items.find((t) => t.state === "in_progress");
        if (active && active.id !== item.id) {
          return `Already working on: ${active.id}. ${active.description}. Complete it first.`;
        }
        if (item.state === "completed") return `Error: ${item.id} is already completed.`;
        item.state = "in_progress";
        return `Started ${item.id}. ${item.description}\n\n${format()}`;
      }

      item.state = "completed";
      return `Completed ${item.id}. ${item.description}\n\n${format()}`;
    },
  });
}

const MAX_SKILL_CHARS = 4000;

// prompt 只放名字和一行描述；完整內容等模型自己判斷需要時才讀進來
// skill 檔在 host 上（專案或 ~/.harness），不經過 sandbox
export function createLoadSkillTool(skills: Skill[]) {
  const byName = new Map(skills.map((s) => [s.name, s]));

  return tool({
    description: `Load the full content of a skill.

WHEN TO USE: the task touches a domain you have a skill for (auth, db, testing,
  deployment, etc.). Check the # Skills section in your instructions.

WHEN NOT TO USE: tasks unrelated to any available skill.

DO NOT USE FOR: tasks where the skill name is not in the listed skills.`,
    inputSchema: z.object({
      name: z.string().describe("Skill name as listed in the Skills section"),
    }),
    execute: async ({ name }) => {
      const skill = byName.get(name);
      if (!skill) return `Unknown skill: ${name}`;
      const content = readFileSync(skill.path, "utf-8");
      // 上限免得一個大 skill 把 context 吃掉
      return content.length > MAX_SKILL_CHARS
        ? content.slice(0, MAX_SKILL_CHARS) + `\n... (truncated at ${MAX_SKILL_CHARS} chars)`
        : content;
    },
  });
}
