import type { Sandbox } from "./sandbox.js";

// 從 package.json 找出驗證關卡，順序固定：typecheck → lint → test → build
// 沒有 package.json 或解析失敗就回空陣列，由 prompt 告訴 agent 驗證有限制
export async function discoverGates(sandbox: Sandbox): Promise<string[]> {
  try {
    const raw = await sandbox.readFile("package.json");
    const pkg = JSON.parse(raw);
    const scripts = pkg.scripts ?? {};
    const gates: string[] = [];

    if (scripts.typecheck || scripts["type-check"]) {
      gates.push(scripts.typecheck ? "npm run typecheck" : "npm run type-check");
    } else if (pkg.devDependencies?.typescript || pkg.dependencies?.typescript) {
      gates.push("npx tsc --noEmit");
    }

    if (scripts.lint) gates.push("npm run lint");
    if (scripts.test) gates.push("npm test");
    if (scripts.build) gates.push("npm run build");

    return gates;
  } catch {
    return [];
  }
}
