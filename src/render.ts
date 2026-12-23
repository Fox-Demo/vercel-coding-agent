import type { TextStreamPart, ToolSet } from "ai";

export interface RenderOutput {
  stdout: (s: string) => void;
  stderr: (s: string) => void;
}

const PREVIEW_LENGTH = 100;

// 只有 agent 的回答走 stdout，工具呼叫和結果走 stderr；`2>/dev/null` 就能只留下回答
// 其他 chunk 類型（step 邊界、reasoning、tool input delta…）目前不需要顯示，直接略過
export function renderChunk(chunk: TextStreamPart<ToolSet>, out: RenderOutput): void {
  switch (chunk.type) {
    case "text-delta":
      out.stdout(chunk.text);
      break;
    case "tool-call":
      out.stderr(`\n[tool] ${chunk.toolName}(${JSON.stringify(chunk.input)})\n`);
      break;
    case "tool-result":
      out.stderr(`  -> ${preview(chunk.output)}\n`);
      break;
    // 工具丟錯不會有 tool-result，不印的話只看得到呼叫、看不到它失敗了
    case "tool-error":
      out.stderr(`  !! ${preview(chunk.error instanceof Error ? chunk.error.message : chunk.error)}\n`);
      break;
  }
}

function preview(value: unknown): string {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return (text ?? String(value)).slice(0, PREVIEW_LENGTH);
}
