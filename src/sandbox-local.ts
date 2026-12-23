import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { execSync } from "node:child_process";
import type { Sandbox } from "./sandbox.js";

// 本機後端：直接包 Node 的 fs 和 child_process，是其他後端比較的基準
export function createLocalSandbox(workingDir: string): Sandbox {
  return {
    type: "local",
    workingDirectory: workingDir,
    readFile: async (p) => readFileSync(resolve(workingDir, p), "utf-8"),
    writeFile: async (p, content) => writeFileSync(resolve(workingDir, p), content),
    exec: async (command) => {
      try {
        const stdout = execSync(command, {
          cwd: workingDir,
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
}
