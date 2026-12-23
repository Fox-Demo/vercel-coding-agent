import { test } from "node:test";
import assert from "node:assert/strict";
import { tool } from "ai";
import { z } from "zod";
import type { Sandbox } from "../src/sandbox.js";
import { createRegistry, registerBuiltins, wrapTool } from "../src/registry.js";

const sandbox: Sandbox = {
  type: "fake",
  workingDirectory: "/repo",
  readFile: async () => "",
  writeFile: async () => {},
  exec: async (command) => ({ stdout: `ran ${command}`, exitCode: 0 }),
  stop: async () => {},
};

const call = { toolCallId: "t", messages: [], context: {} };

const echo = tool({
  description: "echo",
  inputSchema: z.object({ text: z.string() }),
  execute: async ({ text }) => `echo:${text}`,
});

test("registry registers, gets, lists, and overrides by name", () => {
  const registry = createRegistry();
  registry.register("a", echo);
  registry.register("b", echo);
  assert.equal(registry.get("a"), echo);
  assert.equal(registry.get("missing"), undefined);
  assert.deepEqual(registry.list(), ["a", "b"]);
  const other = tool({ description: "other", inputSchema: z.object({}), execute: async () => "x" });
  registry.register("a", other);
  assert.equal(registry.get("a"), other);
  assert.deepEqual(registry.entries().map(([n]) => n), ["a", "b"]);
});

test("registerBuiltins wires every built-in tool", () => {
  const registry = createRegistry();
  registerBuiltins(registry, sandbox, [], () => false);
  assert.deepEqual(registry.list(), ["read", "grep", "edit", "bash", "task", "askUser", "todo", "loadSkill"]);
});

test("builtins pass the approval policy to bash", async () => {
  const registry = createRegistry();
  registerBuiltins(registry, sandbox, [], () => true);
  const result = await registry.get("bash")!.execute!({ command: "rm -rf /" }, call);
  assert.match(result, /^Blocked:/);
});

test("a custom tool registered after builtins is exposed alongside them", async () => {
  const registry = createRegistry();
  registerBuiltins(registry, sandbox, [], () => false);
  registry.register("echo", echo);
  const tools = Object.fromEntries(registry.entries());
  assert.equal(registry.list().at(-1), "echo");
  assert.equal(await tools.echo.execute!({ text: "hi" }, call), "echo:hi");
});

test("wrapTool transforms input before and result after the base tool", async () => {
  const wrapped = wrapTool(echo, {
    beforeExecute: (input) => ({ text: input.text.toUpperCase() }),
    afterExecute: async (result) => `${result}!`,
  });
  assert.equal(wrapped.description, echo.description);
  assert.equal(wrapped.inputSchema, echo.inputSchema);
  assert.equal(await wrapped.execute!({ text: "hi" }, call), "echo:HI!");
});

test("wrapTool without hooks passes through, and rejects tools without execute", async () => {
  assert.equal(await wrapTool(echo, {}).execute!({ text: "hi" }, call), "echo:hi");
  const noExec = tool({ description: "n", inputSchema: z.object({}) });
  await assert.rejects(() => Promise.resolve(wrapTool(noExec, {}).execute!({}, call)), /needs a tool with an execute/);
});
