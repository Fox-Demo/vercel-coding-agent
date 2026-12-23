import { test } from "node:test";
import assert from "node:assert/strict";
import { createApproval } from "../src/approval.js";

const interactive = createApproval({ mode: "interactive" });
const delegated = createApproval({ mode: "delegated", trust: ["npx tsc", "git status"] });
const background = createApproval({ mode: "background" });

const needs = (check: typeof interactive, command: string) => check({ command });

test("interactive allows plain safe commands", () => {
  for (const cmd of ["ls", "ls -la", "git status", "git diff src/system.ts", "cat package.json", "find . -name '*.ts'"]) {
    assert.equal(needs(interactive, cmd), false, cmd);
  }
});

test("interactive blocks commands outside the safe list", () => {
  for (const cmd of ["sed -i '' s/a/b/ index.ts", "cp a b", "npx tsc --noEmit", "cd /repo && ls"]) {
    assert.equal(needs(interactive, cmd), true, cmd);
  }
});

test("safe prefixes cannot smuggle writes or extra commands", () => {
  for (const cmd of [
    "cat > index.ts << 'EOF'\nhacked\nEOF",
    "echo hacked > index.ts",
    "cat a >> b",
    "ls; rm -rf src",
    "ls && rm -rf src",
    "ls || rm -rf src",
    "cat package.json | sh",
    "ls & rm -rf src",
    "echo $(rm -rf src)",
    "echo `rm -rf src`",
    "ls\nrm -rf src",
  ]) {
    assert.equal(needs(interactive, cmd), true, JSON.stringify(cmd));
  }
});

test("safe prefixes cannot write or execute through their own flags", () => {
  for (const cmd of ["find . -delete", "find . -exec rm {} ;", "find . -execdir rm {} +", "find . -fprint out", "git log --output=x", "git diff --output x"]) {
    assert.equal(needs(interactive, cmd), true, cmd);
  }
});

test("prefixes match whole words only", () => {
  for (const cmd of ["lsof -i", "catdoc file", "whichever", "git statusx"]) {
    assert.equal(needs(interactive, cmd), true, cmd);
  }
});

test("delegated applies the same shell-control rules to its trust list", () => {
  assert.equal(needs(delegated, "npx tsc --noEmit"), false);
  assert.equal(needs(delegated, "npx tsc --noEmit && rm -rf src"), true);
  assert.equal(needs(delegated, "ls"), true);
});

test("background allows everything", () => {
  assert.equal(needs(background, "rm -rf src; echo done > x"), false);
});
