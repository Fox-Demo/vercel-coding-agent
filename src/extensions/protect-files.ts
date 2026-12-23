import { basename, normalize } from "node:path";
import type { Subscriber, ToolCallEvent } from "../events.js";

export const DEFAULT_PROTECTED = [".env", "package-lock.json"];

// 只看 edit：它是唯一寫檔的工具，而且 approval 只管 bash，管不到它
// 先 normalize 再取檔名，./config/../.env 或 sub/.env 都會被認出來
export function registerProtectFiles(bus: Subscriber, protectedNames: string[] = DEFAULT_PROTECTED) {
  bus.on("tool_call", async ({ toolName, input }: ToolCallEvent) => {
    if (toolName !== "edit" || typeof input?.path !== "string") return;
    const name = basename(normalize(input.path));
    if (protectedNames.includes(name)) {
      return { block: true, reason: `${input.path} is a protected file; do not modify it.` };
    }
  });
}
