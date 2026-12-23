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

test("renders discovered gates as an ordered list", () => {
  const prompt = buildSystemPrompt({ ...base, verificationCommands: ["npx tsc --noEmit", "npm test"] });
  assert.match(prompt, /running these gates in order:\n1\. `npx tsc --noEmit`\n2\. `npm test`/);
});

test("says so when no gates were discovered", () => {
  assert.match(buildSystemPrompt(base), /\(no verification commands discovered for this project\)/);
  assert.match(buildSystemPrompt({ ...base, verificationCommands: [] }), /no verification commands discovered/);
});

test("requires separating caused failures from pre-existing ones", () => {
  assert.match(buildSystemPrompt(base), /Distinguish failures you caused from failures that were already there/);
});

test("lists the tools that are wired up", () => {
  assert.match(buildSystemPrompt(base), /Available tools: read, grep/);
});

test("tells the agent to ask on ambiguous tasks and act directly on specific ones", () => {
  const prompt = buildSystemPrompt(base);
  assert.match(prompt, /# Handling Ambiguity/);
  assert.match(prompt, /Use askUser to let the user choose\. Do NOT guess\./);
  assert.match(prompt, /do not\s+need askUser\. Act directly\./);
});

test("tells the agent to plan multi-step work with one active todo", () => {
  const prompt = buildSystemPrompt(base);
  assert.match(prompt, /# Planning/);
  assert.match(prompt, /Start ONE item, finish it, complete it, then start the next/);
  assert.match(prompt, /do not need todo\. Act directly\./);
});

test("tells the agent to search before reading", () => {
  const prompt = buildSystemPrompt(base);
  assert.match(prompt, /Search before reading\. Use grep first, then read only what you'll change\./);
  assert.match(prompt, /Don't read files "just in case\." Read what you need when you need it\./);
});

test("lists skills with descriptions only when skills are present", () => {
  const prompt = buildSystemPrompt({ ...base, skills: [{ name: "db", description: "Postgres migrations" }] });
  assert.match(prompt, /# Skills\nThe following skills are available\. Call `loadSkill`[^\n]*\n- db: Postgres migrations/);
  assert.doesNotMatch(buildSystemPrompt(base), /# Skills/);
  assert.doesNotMatch(buildSystemPrompt({ ...base, skills: [] }), /# Skills/);
});
