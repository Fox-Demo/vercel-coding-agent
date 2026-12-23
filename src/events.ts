import { tool, type ModelMessage, type Tool } from "ai";
import type { Sandbox } from "./sandbox.js";

export type LifecycleEvent =
  | "session_start"
  | "tool_call"
  | "tool_result"
  | "session_before_compact"
  | "session_shutdown";

// 各事件 emit 時帶的資料；modify 要回傳同樣形狀的整份資料
export interface SessionEvent { sandbox: Sandbox }
export interface ToolCallEvent { toolName: string; input: any }
export interface ToolResultEvent { toolName: string; input: any; result: any }
export interface CompactEvent { messages: ModelMessage[]; instructions: string }

// 回 void 是 pass-through；block 中止並把 reason 交給模型；modify 換掉資料，後面的 handler 看到的是新的
export type EventResult = { block?: boolean; reason?: string; modify?: any } | void;
export type Handler = (data: any) => Promise<EventResult>;

export interface EventBus {
  on(event: LifecycleEvent, handler: Handler): void;
  emit(event: LifecycleEvent, data: any): Promise<EventResult[]>;
}

// 擴充只拿得到 on，不能自己假裝是 harness 發事件
export type Subscriber = Pick<EventBus, "on">;

export function createEventBus(): EventBus {
  const handlers = new Map<LifecycleEvent, Handler[]>();
  return {
    on: (event, handler) => {
      handlers.set(event, [...(handlers.get(event) ?? []), handler]);
    },
    // 照註冊順序跑；遇到 block 就停，所以兩個都會擋時，先註冊的 reason 勝出
    emit: async (event, data) => {
      const results: EventResult[] = [];
      let current = data;
      for (const handler of handlers.get(event) ?? []) {
        const result = await handler(current);
        results.push(result);
        if (result?.block) break;
        if (result?.modify !== undefined) current = result.modify;
      }
      return results;
    },
  };
}

// 把 emit 的結果收斂成呼叫端要的兩件事：有沒有被擋、最後該用哪份資料
export function settle<T>(data: T, results: EventResult[]): { blocked?: string; data: T } {
  let current = data;
  for (const result of results) {
    if (result?.block) return { blocked: result.reason ?? "no reason given", data: current };
    if (result?.modify !== undefined) current = result.modify;
  }
  return { data: current };
}

// 工具執行前後各發一次事件；description 和 schema 照搬，模型看到的是同一個工具
export function withToolEvents(toolName: string, base: Tool, bus: EventBus): Tool {
  return tool({
    description: base.description,
    inputSchema: base.inputSchema,
    execute: async (input, options) => {
      if (!base.execute) throw new Error("withToolEvents needs a tool with an execute function");

      const call = settle<ToolCallEvent>({ toolName, input }, await bus.emit("tool_call", { toolName, input }));
      if (call.blocked) {
        return `Blocked by extension: ${call.blocked} The ${toolName} call did NOT run.`;
      }

      const result = await base.execute(call.data.input, options);
      const resultData: ToolResultEvent = { toolName, input: call.data.input, result };
      const after = settle(resultData, await bus.emit("tool_result", resultData));
      // 工具已經跑完，block 在這裡只能扣住結果，不能撤銷副作用
      if (after.blocked) return `Result withheld by extension: ${after.blocked}`;
      return after.data.result;
    },
  });
}
