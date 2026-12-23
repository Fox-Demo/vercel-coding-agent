import { test } from "node:test";
import assert from "node:assert/strict";
import { tool } from "ai";
import { z } from "zod";
import type { Sandbox } from "../src/sandbox.js";
import { createEventBus, settle, withToolEvents } from "../src/events.js";
import { registerLogging } from "../src/extensions/logging.js";
import { registerProtectFiles } from "../src/extensions/protect-files.js";
import { COMPACT_SAFETY, registerCompactSafety } from "../src/extensions/compact-safety.js";
import { DEFAULT_COMMIT_MESSAGE, registerAutoCommit } from "../src/extensions/auto-commit.js";

const call = { toolCallId: "t", messages: [], context: {} };

// exec 依指令前綴回固定結果，並記下跑過哪些指令
function fakeSandbox(responses: Record<string, { stdout: string; exitCode: number }>) {
  const commands: string[] = [];
  const sandbox: Sandbox = {
    type: "fake",
    workingDirectory: "/repo",
    readFile: async () => "",
    writeFile: async () => {},
    exec: async (command) => {
      commands.push(command);
      const key = Object.keys(responses).find((k) => command.startsWith(k));
      return key ? responses[key] : { stdout: "", exitCode: 0 };
    },
    stop: async () => {},
  };
  return { sandbox, commands };
}

const edit = (path: string) => ({ toolName: "edit", input: { path, oldString: "a", newString: "b" } });

test("protect-files blocks edits to protected files, including disguised paths", async () => {
  const bus = createEventBus();
  registerProtectFiles(bus);
  for (const path of [".env", "./config/../.env", "sub/package-lock.json"]) {
    const { blocked } = settle(edit(path), await bus.emit("tool_call", edit(path)));
    assert.match(blocked ?? "", /protected file/, path);
  }
});

test("protect-files lets other files and other tools through", async () => {
  const bus = createEventBus();
  registerProtectFiles(bus);
  assert.equal(settle(edit("src/a.ts"), await bus.emit("tool_call", edit("src/a.ts"))).blocked, undefined);
  assert.equal(settle({}, await bus.emit("tool_call", { toolName: "read", input: { path: ".env" } })).blocked, undefined);
  assert.equal(settle({}, await bus.emit("tool_call", { toolName: "edit", input: {} })).blocked, undefined);
});

test("protect-files accepts a custom list", async () => {
  const bus = createEventBus();
  registerProtectFiles(bus, ["secrets.json"]);
  assert.ok(settle({}, await bus.emit("tool_call", edit("secrets.json"))).blocked);
  assert.equal(settle({}, await bus.emit("tool_call", edit(".env"))).blocked, undefined);
});

test("protect-files stops a wrapped edit tool from writing", async () => {
  const bus = createEventBus();
  registerProtectFiles(bus);
  let wrote = false;
  const fakeEdit = tool({
    description: "edit",
    inputSchema: z.object({ path: z.string() }),
    execute: async () => { wrote = true; return "Edited"; },
  });
  const result = await withToolEvents("edit", fakeEdit, bus).execute!({ path: ".env" }, call);
  assert.equal(wrote, false);
  assert.match(result, /^Blocked by extension: \.env is a protected file/);
});

test("logging records calls and results without changing them", async () => {
  const bus = createEventBus();
  const lines: string[] = [];
  registerLogging(bus, (l) => lines.push(l));
  const results = await bus.emit("tool_call", edit("a.ts"));
  assert.deepEqual(settle(edit("a.ts"), results), { data: edit("a.ts") });
  await bus.emit("tool_result", { toolName: "edit", input: {}, result: "x".repeat(500) });
  assert.match(lines[0], /^\[ext:logging\] tool_call edit \{"path":"a\.ts"/);
  assert.match(lines[1], /^\[ext:logging\] tool_result edit x{200}\.\.\.$/);
});

test("logging registered first still sees calls that a later handler blocks", async () => {
  const bus = createEventBus();
  const lines: string[] = [];
  registerLogging(bus, (l) => lines.push(l));
  registerProtectFiles(bus);
  const { blocked } = settle({}, await bus.emit("tool_call", edit(".env")));
  assert.ok(blocked);
  assert.equal(lines.length, 1);
});

test("compact-safety appends the reminder to instructions once", async () => {
  const bus = createEventBus();
  registerCompactSafety(bus);
  const data = { messages: [], instructions: "base" };
  const { data: out } = settle(data, await bus.emit("session_before_compact", data));
  assert.equal(out.instructions, `base\n\n${COMPACT_SAFETY}`);
  assert.equal(out.messages, data.messages);
  const again = settle(out, await bus.emit("session_before_compact", out));
  assert.equal(again.data.instructions, out.instructions);
});

test("auto-commit stages and commits when there are changes", async () => {
  const bus = createEventBus();
  const { sandbox, commands } = fakeSandbox({ "git status": { stdout: " M a.ts\n", exitCode: 0 } });
  const lines: string[] = [];
  registerAutoCommit(bus, DEFAULT_COMMIT_MESSAGE, (l) => lines.push(l));
  await bus.emit("session_shutdown", { sandbox });
  assert.deepEqual(commands, ["git status --porcelain", "git add -A", `git commit -m '${DEFAULT_COMMIT_MESSAGE}'`]);
  assert.match(lines[0], /committed/);
});

test("auto-commit skips when nothing changed or outside a git repo", async () => {
  for (const status of [{ stdout: "", exitCode: 0 }, { stdout: "fatal", exitCode: 128 }]) {
    const bus = createEventBus();
    const { sandbox, commands } = fakeSandbox({ "git status": status });
    registerAutoCommit(bus, "m", () => {});
    await bus.emit("session_shutdown", { sandbox });
    assert.deepEqual(commands, ["git status --porcelain"]);
  }
});

test("auto-commit quotes the message and reports a failed commit without throwing", async () => {
  const bus = createEventBus();
  const { sandbox, commands } = fakeSandbox({
    "git status": { stdout: " M a.ts", exitCode: 0 },
    "git commit": { stdout: "hook rejected", exitCode: 1 },
  });
  const lines: string[] = [];
  registerAutoCommit(bus, "it's done", (l) => lines.push(l));
  await bus.emit("session_shutdown", { sandbox });
  assert.equal(commands.at(-1), `git commit -m 'it'\\''s done'`);
  assert.match(lines[0], /git commit failed: hook rejected/);
});
