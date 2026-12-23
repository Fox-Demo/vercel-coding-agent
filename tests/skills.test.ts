import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discoverSkills, parseFrontmatter } from "../src/skills.js";
import { createLoadSkillTool } from "../src/tools.js";

function writeSkill(dir: string, name: string, content: string) {
  mkdirSync(join(dir, name), { recursive: true });
  writeFileSync(join(dir, name, "SKILL.md"), content);
}

const call = { toolCallId: "t", messages: [], context: {} };

test("parseFrontmatter reads description and strips quotes", () => {
  assert.deepEqual(parseFrontmatter(`---\nname: db\ndescription: "Postgres migrations"\n---\n# Body`), {
    description: "Postgres migrations",
  });
  assert.deepEqual(parseFrontmatter("# No frontmatter"), {});
  assert.deepEqual(parseFrontmatter("---\ndescription: unterminated"), {});
});

test("discoverSkills finds <dir>/<name>/SKILL.md and skips missing dirs", () => {
  const dir = mkdtempSync(join(tmpdir(), "skills-"));
  writeSkill(dir, "auth", "---\ndescription: JWT auth\n---\nbody");
  writeSkill(dir, "bare", "no frontmatter");
  mkdirSync(join(dir, "empty"));
  const skills = discoverSkills([join(dir, "missing"), dir]).sort((a, b) => a.name.localeCompare(b.name));
  assert.deepEqual(
    skills.map((s) => [s.name, s.description]),
    [["auth", "JWT auth"], ["bare", "(no description)"]],
  );
  assert.equal(skills[0].path, join(dir, "auth", "SKILL.md"));
});

test("discoverSkills lets earlier dirs override later ones on name collision", () => {
  const local = mkdtempSync(join(tmpdir(), "local-"));
  const global = mkdtempSync(join(tmpdir(), "global-"));
  writeSkill(local, "db", "---\ndescription: project db\n---");
  writeSkill(global, "db", "---\ndescription: global db\n---");
  writeSkill(global, "deploy", "---\ndescription: global deploy\n---");
  const skills = discoverSkills([local, global]);
  assert.equal(skills.find((s) => s.name === "db")?.description, "project db");
  assert.equal(skills.length, 2);
});

test("loadSkill returns full content, rejects unknown names, and caps size", async () => {
  const dir = mkdtempSync(join(tmpdir(), "skills-"));
  writeSkill(dir, "small", "---\ndescription: s\n---\nhello");
  writeSkill(dir, "big", "x".repeat(5000));
  const loadSkill = createLoadSkillTool(discoverSkills([dir]));
  assert.equal(await loadSkill.execute!({ name: "small" }, call), "---\ndescription: s\n---\nhello");
  assert.equal(await loadSkill.execute!({ name: "nope" }, call), "Unknown skill: nope");
  const big = (await loadSkill.execute!({ name: "big" }, call)) as string;
  assert.ok(big.startsWith("x".repeat(4000) + "\n... (truncated at 4000 chars)"));
  assert.ok(!big.includes("x".repeat(4001)));
});
