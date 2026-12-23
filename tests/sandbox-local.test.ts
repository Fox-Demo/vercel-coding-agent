import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLocalSandbox } from "../src/sandbox-local.js";

const dir = mkdtempSync(join(tmpdir(), "sandbox-local-"));
writeFileSync(join(dir, "hello.txt"), "hi there");
const sandbox = createLocalSandbox(dir);

test("identifies itself as a local sandbox rooted at dir", () => {
  assert.equal(sandbox.type, "local");
  assert.equal(sandbox.workingDirectory, dir);
});

test("readFile resolves paths against dir", async () => {
  assert.equal(await sandbox.readFile("hello.txt"), "hi there");
});

test("writeFile writes to disk relative to dir", async () => {
  await sandbox.writeFile("out.txt", "written");
  assert.equal(readFileSync(join(dir, "out.txt"), "utf-8"), "written");
  assert.equal(await sandbox.readFile("out.txt"), "written");
});

test("exec runs in dir and returns stdout with exit code 0", async () => {
  assert.deepEqual(await sandbox.exec("ls hello.txt"), { stdout: "hello.txt\n", exitCode: 0 });
});

test("exec returns a non-zero exit code instead of throwing", async () => {
  const { stdout, exitCode } = await sandbox.exec("echo boom && exit 3");
  assert.equal(exitCode, 3);
  assert.match(stdout, /boom/);
});

test("stop is a no-op that resolves", async () => {
  await sandbox.stop();
});
