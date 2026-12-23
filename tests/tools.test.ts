import { test } from "node:test";
import assert from "node:assert/strict";
import type { Sandbox } from "../src/sandbox.js";
import { createAskUserTool, createBashTool, createEditTool, createGrepTool, createReadTool, createTodoTool } from "../src/tools.js";

// 假的 Sandbox：記錄收到的指令，回傳預先設定的結果
function fakeSandbox(opts: { files?: Record<string, string>; stdout?: string; exitCode?: number } = {}) {
  const commands: string[] = [];
  const files = { ...opts.files };
  const sandbox: Sandbox = {
    type: "fake",
    workingDirectory: "/repo",
    readFile: async (path) => {
      const content = files[path];
      if (content === undefined) throw new Error(`ENOENT: ${path}`);
      return content;
    },
    writeFile: async (path, content) => {
      files[path] = content;
    },
    exec: async (command) => {
      commands.push(command);
      return { stdout: opts.stdout ?? "", exitCode: opts.exitCode ?? 0 };
    },
    stop: async () => {},
  };
  return { sandbox, commands, files };
}

const call = { toolCallId: "t", messages: [], context: {} };

test("read numbers lines through sandbox.readFile and honors offset/limit", async () => {
  const { sandbox } = fakeSandbox({ files: { "a.ts": "one\ntwo\nthree\nfour" } });
  const read = createReadTool(sandbox);
  assert.equal(await read.execute!({ path: "a.ts" }, call), "1: one\n2: two\n3: three\n4: four");
  assert.equal(await read.execute!({ path: "a.ts", offset: 2, limit: 2 }, call), "2: two\n3: three");
});

test("read caps output at 500 lines", async () => {
  const big = Array.from({ length: 600 }, (_, i) => `line ${i}`).join("\n");
  const { sandbox } = fakeSandbox({ files: { "big.ts": big } });
  const out = (await createReadTool(sandbox).execute!({ path: "big.ts" }, call)) as string;
  assert.equal(out.split("\n").length, 501);
  assert.match(out, /truncated at 500 lines/);
});

test("edit replaces a unique exact string and writes the file back", async () => {
  const { sandbox, files } = fakeSandbox({ files: { "a.ts": "const a = 1;\nconst b = 2;\n" } });
  const out = await createEditTool(sandbox).execute!(
    { path: "a.ts", oldString: "const b = 2;", newString: "const b = 3;" },
    call,
  );
  assert.equal(out, "Edited a.ts: replaced 1 occurrence.");
  assert.equal(files["a.ts"], "const a = 1;\nconst b = 3;\n");
});

test("edit refuses ambiguous matches unless replaceAll is set", async () => {
  const { sandbox, files } = fakeSandbox({ files: { "a.ts": "foo();\nfoo();\n" } });
  const edit = createEditTool(sandbox);
  assert.match(
    (await edit.execute!({ path: "a.ts", oldString: "foo", newString: "bar" }, call)) as string,
    /matches 2 times/,
  );
  assert.equal(files["a.ts"], "foo();\nfoo();\n");
  assert.equal(
    await edit.execute!({ path: "a.ts", oldString: "foo", newString: "bar", replaceAll: true }, call),
    "Edited a.ts: replaced 2 occurrences.",
  );
  assert.equal(files["a.ts"], "bar();\nbar();\n");
});

test("edit reports missing, empty, and no-op oldString without writing", async () => {
  const { sandbox, files } = fakeSandbox({ files: { "a.ts": "x" } });
  const edit = createEditTool(sandbox);
  assert.match((await edit.execute!({ path: "a.ts", oldString: "y", newString: "z" }, call)) as string, /not found/);
  assert.match((await edit.execute!({ path: "a.ts", oldString: "", newString: "z" }, call)) as string, /empty/);
  assert.match((await edit.execute!({ path: "a.ts", oldString: "x", newString: "x" }, call)) as string, /identical/);
  assert.equal(files["a.ts"], "x");
});

test("edit inserts newString literally, without $ replacement patterns", async () => {
  const { sandbox, files } = fakeSandbox({ files: { "a.ts": "price" } });
  await createEditTool(sandbox).execute!({ path: "a.ts", oldString: "price", newString: "$& $1 $$" }, call);
  assert.equal(files["a.ts"], "$& $1 $$");
});

test("grep searches the sandbox working directory", async () => {
  const { sandbox, commands } = fakeSandbox({ stdout: "/repo/a.ts:1:TODO\n" });
  const out = await createGrepTool(sandbox).execute!({ pattern: "TODO", glob: "*.ts" }, call);
  assert.equal(out, "/repo/a.ts:1:TODO");
  assert.match(commands[0], /--include='\*\.ts' -E 'TODO' '\/repo'/);
});

test("grep reports no matches when grep exits 1 with empty output", async () => {
  const { sandbox } = fakeSandbox({ stdout: "", exitCode: 1 });
  assert.equal(await createGrepTool(sandbox).execute!({ pattern: "nope" }, call), "No matches found.");
});

test("grep caps results at 50 matches", async () => {
  const stdout = Array.from({ length: 80 }, (_, i) => `/repo/a.ts:${i}:hit`).join("\n");
  const { sandbox } = fakeSandbox({ stdout });
  const out = (await createGrepTool(sandbox).execute!({ pattern: "hit" }, call)) as string;
  assert.equal(out.split("\n").length, 51);
  assert.match(out, /\(80 total, showing first 50\)/);
});

test("bash does not reach the sandbox when approval is required", async () => {
  const { sandbox, commands } = fakeSandbox();
  const out = await createBashTool(sandbox, () => true).execute!({ command: "rm -rf src" }, call);
  assert.match(out as string, /did NOT run/);
  assert.equal(commands.length, 0);
});

test("bash returns stdout, or the exit code on failure", async () => {
  const ok = createBashTool(fakeSandbox({ stdout: "hi\n" }).sandbox, () => false);
  assert.equal(await ok.execute!({ command: "echo hi" }, call), "hi\n");
  const fail = createBashTool(fakeSandbox({ stdout: "boom", exitCode: 2 }).sandbox, () => false);
  assert.equal(await fail.execute!({ command: "false" }, call), "Exit 2: boom");
});

test("askUser numbers the options and returns a pending-question string", async () => {
  const askUser = createAskUserTool();
  const out = await askUser.execute!(
    { question: "Which auth?", options: ["OAuth", "JWT"] },
    { toolCallId: "t", messages: [], context: {} },
  );
  assert.equal(out, 'Asked: "Which auth?"\nOptions:\n1. OAuth\n2. JWT\n\n(Awaiting user response.)');
});

test("askUser only accepts two to four options", () => {
  const schema = createAskUserTool().inputSchema as unknown as { safeParse(v: unknown): { success: boolean } };
  const ask = (n: number) => schema.safeParse({ question: "q", options: Array.from({ length: n }, (_, i) => `o${i}`) });
  assert.equal(ask(1).success, false);
  assert.equal(ask(2).success, true);
  assert.equal(ask(4).success, true);
  assert.equal(ask(5).success, false);
});

test("todo adds pending items with incrementing ids and lists them", async () => {
  const todo = createTodoTool();
  assert.equal(await todo.execute!({ action: "list" }, call), "No todos.");
  await todo.execute!({ action: "add", description: "first" }, call);
  await todo.execute!({ action: "add", description: "second" }, call);
  assert.equal(await todo.execute!({ action: "list" }, call), "[ ] 1. first\n[ ] 2. second");
});

test("todo rejects starting a second item while one is in progress", async () => {
  const todo = createTodoTool();
  await todo.execute!({ action: "add", description: "first" }, call);
  await todo.execute!({ action: "add", description: "second" }, call);
  await todo.execute!({ action: "start", id: 1 }, call);
  assert.equal(
    await todo.execute!({ action: "start", id: 2 }, call),
    "Already working on: 1. first. Complete it first.",
  );
  await todo.execute!({ action: "complete", id: 1 }, call);
  await todo.execute!({ action: "start", id: 2 }, call);
  assert.equal(await todo.execute!({ action: "list" }, call), "[x] 1. first\n[>] 2. second");
});

test("todo reports unknown ids and missing descriptions", async () => {
  const todo = createTodoTool();
  assert.equal(await todo.execute!({ action: "start", id: 9 }, call), "Error: no todo with id 9.");
  assert.equal(await todo.execute!({ action: "add" }, call), "Error: add requires a description.");
});
