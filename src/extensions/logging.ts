import type { Subscriber, ToolCallEvent, ToolResultEvent } from "../events.js";

const MAX_PREVIEW = 200;

const preview = (value: unknown) => {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.length > MAX_PREVIEW ? `${text.slice(0, MAX_PREVIEW)}...` : text;
};

// 只記錄不攔截；要排在最前面註冊，才記得到後來被別的 handler 擋下的呼叫
export function registerLogging(bus: Subscriber, log: (line: string) => void = console.error) {
  bus.on("tool_call", async ({ toolName, input }: ToolCallEvent) => {
    log(`[ext:logging] tool_call ${toolName} ${preview(input)}`);
  });
  bus.on("tool_result", async ({ toolName, result }: ToolResultEvent) => {
    log(`[ext:logging] tool_result ${toolName} ${preview(result)}`);
  });
}
