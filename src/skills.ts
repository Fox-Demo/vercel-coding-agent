import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface Skill {
  name: string;
  description: string;
  path: string;
}

// 只取 frontmatter 的 description，不為了一個欄位引入 YAML 套件
export function parseFrontmatter(md: string): { description?: string } {
  if (!md.startsWith("---")) return {};
  const end = md.indexOf("\n---", 3);
  if (end < 0) return {};
  const block = md.slice(3, end);
  const descLine = block.split("\n").find((l) => l.startsWith("description:"));
  return {
    description: descLine
      ?.replace("description:", "")
      .trim()
      .replace(/^['"]|['"]$/g, ""),
  };
}

// 掃 <dir>/<name>/SKILL.md；dirs 依優先序排列，同名時先出現的勝出（專案的蓋掉全域的）
export function discoverSkills(dirs: string[]): Skill[] {
  const skills: Skill[] = [];
  const seen = new Set<string>();
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir)) {
      const path = join(dir, entry, "SKILL.md");
      if (existsSync(path) && !seen.has(entry)) {
        seen.add(entry);
        const { description } = parseFrontmatter(readFileSync(path, "utf-8"));
        skills.push({ name: entry, description: description || "(no description)", path });
      }
    }
  }
  return skills;
}
