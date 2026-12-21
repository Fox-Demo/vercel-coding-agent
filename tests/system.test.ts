import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSystemPrompt } from "../src/system.js";

const base = { workingDirectory: "/repo", sandboxType: "local", toolNames: ["read", "grep"] };

test("includes the current branch only when gitBranch is set", () => {
  assert.match(buildSystemPrompt({ ...base, gitBranch: "main" }), /Current branch: main/);
  assert.doesNotMatch(buildSystemPrompt(base), /Current branch/);
});

test("includes project instructions only when projectContext is set", () => {
  assert.match(buildSystemPrompt({ ...base, projectContext: "Use bun." }), /# Project Instructions[\s\S]*Use bun\./);
  assert.doesNotMatch(buildSystemPrompt(base), /# Project Instructions/);
});

test("includes the verification contract before project instructions", () => {
  const prompt = buildSystemPrompt({ ...base, projectContext: "Use bun." });
  assert.match(prompt, /# Verification/);
  assert.match(prompt, /Do NOT claim "tests pass" without running them\./);
  assert.ok(prompt.indexOf("# Verification") < prompt.indexOf("# Project Instructions"));
});

test("lists the tools that are wired up", () => {
  assert.match(buildSystemPrompt(base), /Available tools: read, grep/);
});
