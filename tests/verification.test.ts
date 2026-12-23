import { test } from "node:test";
import assert from "node:assert/strict";
import type { Sandbox } from "../src/sandbox.js";
import { discoverGates } from "../src/verification.js";

// files 裡沒有的路徑一律當成不存在
function sandboxWith(files: Record<string, string>): Sandbox {
  return {
    type: "fake",
    workingDirectory: "/repo",
    readFile: async (path) => {
      const content = files[path];
      if (content === undefined) throw new Error(`ENOENT: ${path}`);
      return content;
    },
    writeFile: async () => {},
    exec: async () => ({ stdout: "", exitCode: 0 }),
    stop: async () => {},
  };
}

const gates = (pkg: object | string | undefined, lockfile?: string) => {
  const files: Record<string, string> = lockfile ? { [lockfile]: "" } : {};
  if (pkg !== undefined) files["package.json"] = typeof pkg === "object" ? JSON.stringify(pkg) : pkg;
  return discoverGates(sandboxWith(files));
};

test("returns gates in typecheck, lint, test, build order", async () => {
  const scripts = { build: "x", test: "x", lint: "x", typecheck: "x" };
  assert.deepEqual(await gates({ scripts }), ["npm run typecheck", "npm run lint", "npm test", "npm run build"]);
});

test("runs the type-check script by its own name", async () => {
  assert.deepEqual(await gates({ scripts: { "type-check": "x" } }), ["npm run type-check"]);
});

test("falls back to tsc when typescript is installed without a typecheck script", async () => {
  assert.deepEqual(await gates({ devDependencies: { typescript: "^5" } }), ["npx tsc --noEmit"]);
  assert.deepEqual(await gates({ dependencies: { typescript: "^5" } }), ["npx tsc --noEmit"]);
});

test("returns no gates when package.json is missing, invalid, or has no scripts", async () => {
  assert.deepEqual(await gates(undefined), []);
  assert.deepEqual(await gates("{ not json"), []);
  assert.deepEqual(await gates({}), []);
});

test("uses bun run for every script in a bun project, never bun test", async () => {
  const scripts = { typecheck: "x", test: "x" };
  assert.deepEqual(await gates({ scripts }, "bun.lock"), ["bun run typecheck", "bun run test"]);
  assert.deepEqual(await gates({ scripts }, "bun.lockb"), ["bun run typecheck", "bun run test"]);
});

test("picks pnpm or yarn from their lockfiles", async () => {
  const scripts = { test: "x", build: "x" };
  assert.deepEqual(await gates({ scripts }, "pnpm-lock.yaml"), ["pnpm run test", "pnpm run build"]);
  assert.deepEqual(await gates({ scripts }, "yarn.lock"), ["yarn run test", "yarn run build"]);
});

test("runs the tsc fallback through the detected package manager", async () => {
  const pkg = { devDependencies: { typescript: "^5" } };
  assert.deepEqual(await gates(pkg, "bun.lock"), ["bunx tsc --noEmit"]);
  assert.deepEqual(await gates(pkg, "pnpm-lock.yaml"), ["pnpm exec tsc --noEmit"]);
  assert.deepEqual(await gates(pkg, "yarn.lock"), ["yarn tsc --noEmit"]);
});
