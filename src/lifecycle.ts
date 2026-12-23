import type { Sandbox, SandboxLifecycle } from "./sandbox.js";

// 在 afterStart 和 beforeStop 之間執行 run；不管哪一步出錯，sandbox.stop() 都一定會跑，
// 否則 cloud VM 會繼續計費
export async function withSandbox<T>(
  sandbox: Sandbox,
  lifecycle: SandboxLifecycle,
  run: () => Promise<T>,
): Promise<T> {
  try {
    await lifecycle.afterStart?.(sandbox);
    return await run();
  } finally {
    try {
      await lifecycle.beforeStop?.(sandbox);
    } finally {
      await sandbox.stop();
    }
  }
}
