import { posix } from "node:path";
import { Sandbox as JustBashSandbox } from "just-bash";
import type { Sandbox } from "./sandbox.js";

// overlayRoot 的真實目錄在虛擬檔案系統裡固定掛在這裡，不是 / 也不是原本的路徑
const MOUNT = "/home/user/project";

// 記憶體內後端：讀取來自真實磁碟，寫入只留在記憶體，真實檔案不會被改動
export async function createJustBashSandbox(dir: string): Promise<Sandbox> {
  const jb = await JustBashSandbox.create({ overlayRoot: dir, timeoutMs: 30_000 });

  return {
    type: "just-bash",
    // 工具和 prompt 看到的是虛擬路徑；真實路徑 dir 只用在 overlayRoot
    workingDirectory: MOUNT,
    readFile: async (p) => jb.readFile(posix.resolve(MOUNT, p)),
    writeFile: async (p, content) => jb.writeFiles({ [posix.resolve(MOUNT, p)]: content }),
    exec: async (command) => {
      const cmd = await jb.runCommand(command, { cwd: MOUNT });
      const finished = await cmd.wait();
      return {
        stdout: await cmd.output(),
        exitCode: finished.exitCode,
      };
    },
    stop: () => jb.stop(),
  };
}
