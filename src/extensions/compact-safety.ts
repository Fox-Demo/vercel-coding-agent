import type { CompactEvent, Subscriber } from "../events.js";

export const COMPACT_SAFETY = `# History pruning
Older tool calls and results are removed from the conversation as it grows.
Do not rely on file contents or command output you no longer see: re-read a file before editing it,
and re-run the verification command instead of assuming an earlier run still holds.`;

// 修剪前把提醒補進 instructions；每步內容都一樣，system prompt 的快取前綴才不會一直變
export function registerCompactSafety(bus: Subscriber) {
  bus.on("session_before_compact", async (data: CompactEvent) => {
    if (data.instructions.includes(COMPACT_SAFETY)) return;
    return { modify: { ...data, instructions: `${data.instructions}\n\n${COMPACT_SAFETY}` } };
  });
}
