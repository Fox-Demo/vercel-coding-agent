import type { SessionEvent, Subscriber } from "../events.js";

// 這個專案的 AGENTS.md 規定 commit 要用 feat(scope): message
export const DEFAULT_COMMIT_MESSAGE = "feat(agent): commit changes from agent session";

// session 結束時把工作目錄的變更全部 commit；跑在 beforeStop 裡，失敗只記錄不丟錯，sandbox 照樣會 stop
export function registerAutoCommit(
  bus: Subscriber,
  message: string = DEFAULT_COMMIT_MESSAGE,
  log: (line: string) => void = console.error,
) {
  bus.on("session_shutdown", async ({ sandbox }: SessionEvent) => {
    const status = await sandbox.exec("git status --porcelain");
    if (status.exitCode !== 0) return log(`[ext:auto-commit] skipped: not a git repository`);
    if (!status.stdout.trim()) return log(`[ext:auto-commit] skipped: no changes`);

    const add = await sandbox.exec("git add -A");
    if (add.exitCode !== 0) return log(`[ext:auto-commit] git add failed: ${add.stdout}`);
    const commit = await sandbox.exec(`git commit -m '${message.replace(/'/g, `'\\''`)}'`);
    log(
      commit.exitCode === 0
        ? `[ext:auto-commit] committed: ${message}`
        : `[ext:auto-commit] git commit failed: ${commit.stdout}`,
    );
  });
}
