import { ToolLoopAgent, isStepCount, tool } from "ai";
import { z } from "zod";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { execSync } from "node:child_process";
import { anthropic } from "@ai-sdk/anthropic";

const cwd = resolve(process.argv[2] || process.cwd());

const SAFE_PREFIXES = [
  "ls", "cat", "echo", "pwd", "which", "find",
  "head", "tail", "wc", "git log", "git status", "git diff",
];

// Bash 的操作環境
interface BashOperations {
  exec(command: string): Promise<{ stdout: string; exitCode: number }>;
}

// 審核模式：interactive 只放行安全指令、background 全部放行、delegated 只放行 trust 清單
type ApprovalConfig =
  | { mode: "interactive" }
  | { mode: "background" }
  | { mode: "delegated"; trust: string[] };

function createApproval(config: ApprovalConfig) {
  return ({ command }: { command: string }) => {
    if (config.mode === "background") return false;

    if (config.mode === "delegated") {
      return !config.trust.some((p) => command.trim().startsWith(p));
    }

    return !SAFE_PREFIXES.some((p) => command.trim().startsWith(p));
  };
}

// 從環境變數讀審核模式，例：APPROVAL_MODE=delegated APPROVAL_TRUST="pwd,git status"
function approvalConfigFromEnv(): ApprovalConfig {
  const mode = process.env.APPROVAL_MODE || "interactive";
  if (mode === "interactive" || mode === "background") return { mode };
  if (mode === "delegated") {
    const trust = (process.env.APPROVAL_TRUST || "")
      .split(",")
      .map((p) => p.trim())
      .filter(Boolean);
    return { mode, trust };
  }
  throw new Error(`Unknown APPROVAL_MODE "${mode}" (expected interactive, background, or delegated)`);
}

function createBashTool(
  operations: BashOperations,
  requiresApproval: (input: { command: string }) => boolean,
) {
  return tool({
    description: `Execute a shell command in the working directory. Returns stdout, or the exit code with output on failure.

WHEN TO USE: listing files and directories, git operations (status, log, diff),
  checking which binaries are installed, counting lines or files.

WHEN NOT TO USE: reading file contents (use read instead).
  Searching for patterns (use grep instead).

DO NOT USE FOR: reading files (use read), searching code (use grep).

USAGE: command is a single shell string, run in the working directory.
  Commands not approved by the approval policy are blocked and return a clear error message.

EXAMPLES:
  - List files: command "ls -la"
  - Check git status: command "git status"
  - Show recent commits: command "git log --oneline -5"`,
    inputSchema: z.object({
      command: z.string().describe("Shell command to execute"),
    }),
    execute: async ({ command }) => {
      if (requiresApproval({ command })) {
        return `Blocked: "${command}" requires approval.`;
      }
      const { stdout, exitCode } = await operations.exec(command);
      if (exitCode !== 0) return `Exit ${exitCode}: ${stdout}`;
      return stdout || "(no output)";
    },
  });
}

const localOps: BashOperations = {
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
};

// 工廠模式切換環境
const bash = createBashTool(localOps, createApproval(approvalConfigFromEnv()));

const read = tool({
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
    const abs = resolve(cwd, filePath);
    const content = readFileSync(abs, "utf-8");
    let lines = content.split("\n");

    if (offset) lines = lines.slice(offset - 1);
    if (limit) lines = lines.slice(0, limit);

    const MAX_LINES = 500;
    const truncated = lines.length > MAX_LINES;
    if (truncated) lines = lines.slice(0, MAX_LINES);

    const numbered = lines.map((l, i) => `${(offset || 1) + i}: ${l}`);
    return truncated
      ? numbered.join("\n") + `\n... (truncated at ${MAX_LINES} lines)`
      : numbered.join("\n");
  },
});

const grep = tool({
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
    const dir = resolve(cwd, searchPath || ".");
    const escapedPattern = pattern.replace(/'/g, `'\\''`);
    const escapedGlob = (globFilter || "*").replace(/'/g, `'\\''`);
    const cmd = `grep -rn --exclude-dir=node_modules --exclude-dir=.git --include='${escapedGlob}' -E '${escapedPattern}' '${dir}' 2>/dev/null`;

    try {
      const stdout = execSync(cmd, { encoding: "utf-8", timeout: 10_000 });
      const lines = stdout.trim().split("\\n").filter(Boolean);

      const MAX_MATCHES = 50;
      const truncated = lines.length > MAX_MATCHES;
      const result = truncated ? lines.slice(0, MAX_MATCHES) : lines;

      return truncated
        ? result.join("\\n") + `\\n... (${lines.length} total, showing first ${MAX_MATCHES})`
        : result.join("\\n") || "No matches found.";
    } catch (error: any) {
      const stdout = String(error?.stdout || "").trim();
      if (stdout) {
        const lines = stdout.split("\\n").filter(Boolean);
        const MAX_MATCHES = 50;
        const truncated = lines.length > MAX_MATCHES;
        const result = truncated ? lines.slice(0, MAX_MATCHES) : lines;
        return truncated
          ? result.join("\\n") + `\\n... (${lines.length} total, showing first ${MAX_MATCHES})`
          : result.join("\\n");
      }
      return "No matches found.";
    }
  },
});

const agent = new ToolLoopAgent({
  model: anthropic("claude-haiku-4-5"),
  instructions: `You are a coding agent working in: ${cwd}

  # Agency
  - USE your tools. Read files, search code, run commands, then answer.
  - Do NOT explain what you WOULD do. Actually do it.
  - Prefer grep for searching, read for viewing files.
  - Use bash only for commands that aren't covered by other tools.

  # Guardrails
  - Prefer simple, minimal changes
  - Search before creating, and reuse existing patterns
  - No new dependencies without asking`,
  tools: { read, grep, bash },
  stopWhen: isStepCount(10),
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
