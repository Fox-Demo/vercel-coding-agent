import { test } from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { parseCliArgs } from "../src/cli.js";

test("defaults to local sandbox, haiku, current directory, and a greeting", () => {
  assert.deepEqual(parseCliArgs([]), {
    help: false,
    sandbox: "local",
    model: "claude-haiku-4-5",
    cwd: process.cwd(),
    prompt: "Hello!",
  });
});

test("reads flags and splits positionals into directory and prompt", () => {
  const args = parseCliArgs(["--sandbox=just-bash", "--model", "claude-sonnet-5", "src", "Read", "the", "file"]);
  assert.deepEqual(args, {
    help: false,
    sandbox: "just-bash",
    model: "claude-sonnet-5",
    cwd: resolve("src"),
    prompt: "Read the file",
  });
});

test("rejects unknown sandboxes and flags", () => {
  assert.throws(() => parseCliArgs(["--sandbox=vercel"]), /Unknown --sandbox "vercel"/);
  assert.throws(() => parseCliArgs(["--nope"]), /Unknown option/);
});

test("recognizes --help and -h", () => {
  assert.equal(parseCliArgs(["--help"]).help, true);
  assert.equal(parseCliArgs(["-h"]).help, true);
});
