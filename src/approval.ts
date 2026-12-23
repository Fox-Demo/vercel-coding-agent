export const SAFE_PREFIXES = [
  "ls", "cat", "echo", "pwd", "which", "find",
  "head", "tail", "wc", "git log", "git status", "git diff",
];

// 審核模式：interactive 只放行安全指令、background 全部放行、delegated 只放行 trust 清單
export type ApprovalConfig =
  | { mode: "interactive" }
  | { mode: "background" }
  | { mode: "delegated"; trust: string[] };

// 串接、重導向、子命令、換行（heredoc）會讓「安全前綴」後面接上任意指令
const SHELL_CONTROL = /[;&|<>`\n]|\$\(/;

// 安全前綴本身也能寫檔或執行：find -exec/-delete、git log/diff --output
const UNSAFE_FLAGS = /\s-(exec|execdir|ok|okdir|delete|fprint|fprint0|fprintf|fls)\b|\s--output\b/;

// 整個詞比對，避免 "ls" 放行 "lsof"、"cat" 放行 "catdoc"
function matchesPrefix(command: string, prefix: string): boolean {
  return command === prefix || command.startsWith(prefix + " ");
}

export function createApproval(config: ApprovalConfig) {
  return ({ command }: { command: string }) => {
    if (config.mode === "background") return false;

    const cmd = command.trim();
    if (SHELL_CONTROL.test(cmd) || UNSAFE_FLAGS.test(cmd)) return true;

    const allowed = config.mode === "delegated" ? config.trust : SAFE_PREFIXES;
    return !allowed.some((p) => matchesPrefix(cmd, p));
  };
}

// 從環境變數讀審核模式，例：APPROVAL_MODE=delegated APPROVAL_TRUST="pwd,git status"
export function approvalConfigFromEnv(): ApprovalConfig {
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
