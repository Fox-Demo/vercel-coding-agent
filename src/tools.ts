import { ToolLoopAgent, isStepCount, tool, type LanguageModel } from "ai";
import { anthropic } from "@ai-sdk/anthropic";
import { z } from "zod";
import { resolve } from "node:path";
import type { Sandbox } from "./sandbox.js";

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

const EXPLORER_MAX_STEPS = 5;

// 唯讀的 explorer subagent：只拿得到 read 和 grep，不能寫檔、不能跑 bash
// 每次呼叫都建新的 agent，研究過程的 tool call 留在 subagent 裡，只把結論回給 parent
export function createTaskTool(
  sandbox: Sandbox,
  parentTools: {
    read: ReturnType<typeof createReadTool>;
    grep: ReturnType<typeof createGrepTool>;
  },
  model: LanguageModel = anthropic("claude-haiku-4-5"),
) {
  return tool({
    description: `Delegate research to a read-only subagent.

WHEN TO USE: investigating a codebase, finding patterns, gathering context
  across many files.

WHEN NOT TO USE: making changes (the subagent cannot write or run commands).

DO NOT USE FOR: tasks that need decisions or askUser interactions.`,
    inputSchema: z.object({
      description: z.string().describe("What the subagent should investigate"),
    }),
    execute: async ({ description }) => {
      const explorer = new ToolLoopAgent({
        model,
        instructions: `You are an explorer agent. Investigate and report back concisely.
Working directory: ${sandbox.workingDirectory}`,
        tools: { read: parentTools.read, grep: parentTools.grep },
        stopWhen: isStepCount(EXPLORER_MAX_STEPS),
      });

      // 工具回字串給 model，subagent 失敗也回錯誤訊息，不要把 parent 的 loop 炸掉
      try {
        const { text, steps } = await explorer.generate({ prompt: description });
        return text
          ? `[Explorer: ${steps.length} steps]\n${text}`
          : "(no response from subagent)";
      } catch (e) {
        return `Subagent error: ${e instanceof Error ? e.message : String(e)}`;
      }
    },
  });
}
