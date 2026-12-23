import { test } from "node:test";
import assert from "node:assert/strict";
import type { Sandbox } from "../src/sandbox.js";
import { discoverGates } from "../src/verification.js";

// 只有 package.json 內容會被讀；undefined 代表檔案不存在
function sandboxWith(pkg: string | undefined): Sandbox {
  return {
    type: "fake",
    workingDirectory: "/repo",
    readFile: async (path) => {
      if (path !== "package.json" || pkg === undefined) throw new Error(`ENOENT: ${path}`);
      return pkg;
    },
    writeFile: async () => {},
    exec: async () => ({ stdout: "", exitCode: 0 }),
    stop: async () => {},
  };
}

const gates = (pkg: object | string | undefined) =>
  discoverGates(sandboxWith(typeof pkg === "object" ? JSON.stringify(pkg) : pkg));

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
