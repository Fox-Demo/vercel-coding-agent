import type { Sandbox } from "./sandbox.js";

type PackageManager = "npm" | "bun" | "pnpm" | "yarn";

// 先找到的 lockfile 決定套件管理器；都沒有就用 npm
const LOCKFILES: [string, PackageManager][] = [
  ["bun.lock", "bun"],
  ["bun.lockb", "bun"],
  ["pnpm-lock.yaml", "pnpm"],
  ["yarn.lock", "yarn"],
];

// 跑 package.json 的 test script 一律用 `<pm> run test`：`bun test` 是 Bun 自己的 test runner，不會讀 script
const TSC: Record<PackageManager, string> = {
  npm: "npx tsc --noEmit",
  bun: "bunx tsc --noEmit",
  pnpm: "pnpm exec tsc --noEmit",
  yarn: "yarn tsc --noEmit",
};

// Sandbox 沒有 exists，讀得到就算存在
async function detectPackageManager(sandbox: Sandbox): Promise<PackageManager> {
  for (const [file, pm] of LOCKFILES) {
    try {
      await sandbox.readFile(file);
      return pm;
    } catch {}
  }
  return "npm";
}

// 從 package.json 找出驗證關卡，順序固定：typecheck → lint → test → build
// 沒有 package.json 或解析失敗就回空陣列，由 prompt 告訴 agent 驗證有限制
export async function discoverGates(sandbox: Sandbox): Promise<string[]> {
  try {
    const raw = await sandbox.readFile("package.json");
    const pkg = JSON.parse(raw);
    const scripts = pkg.scripts ?? {};
    const pm = await detectPackageManager(sandbox);
    const run = (script: string) => (pm === "npm" && script === "test" ? "npm test" : `${pm} run ${script}`);
    const gates: string[] = [];

    if (scripts.typecheck || scripts["type-check"]) {
      gates.push(run(scripts.typecheck ? "typecheck" : "type-check"));
    } else if (pkg.devDependencies?.typescript || pkg.dependencies?.typescript) {
      gates.push(TSC[pm]);
    }

    if (scripts.lint) gates.push(run("lint"));
    if (scripts.test) gates.push(run("test"));
    if (scripts.build) gates.push(run("build"));

    return gates;
  } catch {
    return [];
  }
}
