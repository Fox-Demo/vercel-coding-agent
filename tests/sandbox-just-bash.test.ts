import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJustBashSandbox } from "../src/sandbox-just-bash.js";

const dir = mkdtempSync(join(tmpdir(), "sandbox-just-bash-"));
writeFileSync(join(dir, "hello.txt"), "hi there");
const sandbox = await createJustBashSandbox(dir);

test("exposes the virtual mount point, not the real path", () => {
  assert.equal(sandbox.type, "just-bash");
  assert.equal(sandbox.workingDirectory, "/home/user/project");
});

test("readFile reads real files through the mount, by relative or mounted path", async () => {
  assert.equal(await sandbox.readFile("hello.txt"), "hi there");
  assert.equal(await sandbox.readFile("/home/user/project/hello.txt"), "hi there");
});

test("readFile cannot see the real host path", async () => {
  await assert.rejects(sandbox.readFile(join(dir, "hello.txt")));
});

test("exec runs in the mount and reports exit codes without throwing", async () => {
  assert.deepEqual(await sandbox.exec("pwd"), { stdout: "/home/user/project\n", exitCode: 0 });
  assert.equal((await sandbox.exec("exit 3")).exitCode, 3);
});

test("writes stay in memory and never touch the real directory", async () => {
  await sandbox.exec("echo hello > scratch.txt && echo changed > hello.txt");
  assert.equal(await sandbox.readFile("scratch.txt"), "hello\n");
  assert.equal(existsSync(join(dir, "scratch.txt")), false);
  assert.equal(readFileSync(join(dir, "hello.txt"), "utf-8"), "hi there");
});

test("writeFile stays in memory and is visible to readFile and exec", async () => {
  await sandbox.writeFile("edited.txt", "via writeFile");
  assert.equal(await sandbox.readFile("edited.txt"), "via writeFile");
  assert.equal((await sandbox.exec("cat edited.txt")).stdout, "via writeFile");
  assert.equal(existsSync(join(dir, "edited.txt")), false);
});
