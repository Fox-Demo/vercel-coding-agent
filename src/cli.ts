import { parseArgs } from "node:util";
import { resolve } from "node:path";
import type { Sandbox } from "./sandbox.js";
import { createJustBashSandbox } from "./sandbox-just-bash.js";
import { createLocalSandbox } from "./sandbox-local.js";

const SANDBOXES = ["local", "just-bash"] as const;
type SandboxFlag = (typeof SANDBOXES)[number];

export const HELP = `Usage: index.ts [options] [dir] [prompt...]

Arguments:
  dir                  Working directory for the agent (default: current directory)
  prompt               Task for the agent (default: "Hello!")

Options:
  --sandbox <type>     Sandbox backend: ${SANDBOXES.join(" | ")} (default: local)
  --model <id>         Anthropic model id (default: claude-haiku-4-5)
  -h, --help           Show this help and exit
`;

export interface CliArgs {
  help: boolean;
  sandbox: SandboxFlag;
  model: string;
  cwd: string;
  prompt: string;
}

// CLI 只負責把 argv 轉成設定；agent、工具、sandbox 不知道自己是被 CLI 叫起來的
// 第一個 positional 是工作目錄，其餘接起來當 prompt
export function parseCliArgs(argv: string[]): CliArgs {
  const { values, positionals } = parseArgs({
    args: argv,
    options: {
      sandbox: { type: "string", default: "local" },
      // 走 @ai-sdk/anthropic，所以是 Anthropic 的 model id，不是 gateway 的 "anthropic/..." 格式
      model: { type: "string", default: "claude-haiku-4-5" },
      help: { type: "boolean", short: "h", default: false },
    },
    allowPositionals: true,
  });

  const sandbox = values.sandbox;
  if (!SANDBOXES.includes(sandbox as SandboxFlag)) {
    throw new Error(`Unknown --sandbox "${sandbox}" (expected ${SANDBOXES.join(" or ")})`);
  }

  const [dir, ...rest] = positionals;
  return {
    help: values.help,
    sandbox: sandbox as SandboxFlag,
    model: values.model,
    cwd: resolve(dir || process.cwd()),
    prompt: rest.join(" ") || "Hello!",
  };
}

export async function sandboxFromFlag(flag: SandboxFlag, cwd: string): Promise<Sandbox> {
  return flag === "just-bash" ? createJustBashSandbox(cwd) : createLocalSandbox(cwd);
}
