import { tool, type Tool } from "ai";
import type { Sandbox } from "./sandbox.js";
import type { Skill } from "./skills.js";
import {
  createAskUserTool,
  createBashTool,
  createEditTool,
  createGrepTool,
  createLoadSkillTool,
  createReadTool,
  createTaskTool,
  createTodoTool,
} from "./tools.js";

// 工具集中在一個地方登記；agent 的 tools 和 prompt 的工具清單都從這裡產生，不會兩邊對不上
export interface ToolRegistry {
  register(name: string, tool: Tool): void;
  get(name: string): Tool | undefined;
  list(): string[];
  entries(): [string, Tool][];
}

export function createRegistry(): ToolRegistry {
  const tools = new Map<string, Tool>();
  return {
    // 同名再登記會覆蓋，wrapTool 包過的版本就是這樣換上去的
    register: (name, tool) => {
      tools.set(name, tool);
    },
    get: (name) => tools.get(name),
    list: () => [...tools.keys()],
    entries: () => [...tools.entries()],
  };
}

export function registerBuiltins(
  registry: ToolRegistry,
  sandbox: Sandbox,
  skills: Skill[],
  requiresApproval: (input: { command: string }) => boolean,
) {
  const read = createReadTool(sandbox);
  const grep = createGrepTool(sandbox);
  registry.register("read", read);
  registry.register("grep", grep);
  registry.register("edit", createEditTool(sandbox));
  registry.register("bash", createBashTool(sandbox, requiresApproval));
  // subagent 拿原本的 read/grep，不吃到之後對 registry 做的包裝或覆蓋
  registry.register("task", createTaskTool(sandbox, { read, grep }));
  registry.register("askUser", createAskUserTool());
  registry.register("todo", createTodoTool());
  registry.register("loadSkill", createLoadSkillTool(skills));
}

interface WrapHooks {
  beforeExecute?: (input: any) => any | Promise<any>;
  afterExecute?: (result: any) => any | Promise<any>;
}

// 不改原工具就能在前後加處理：description 和 schema 照搬，模型看到的是同一個工具
export function wrapTool(base: Tool, hooks: WrapHooks): Tool {
  return tool({
    description: base.description,
    inputSchema: base.inputSchema,
    execute: async (input, options) => {
      if (!base.execute) throw new Error("wrapTool needs a tool with an execute function");
      const transformed = hooks.beforeExecute ? await hooks.beforeExecute(input) : input;
      const result = await base.execute(transformed, options);
      return hooks.afterExecute ? await hooks.afterExecute(result) : result;
    },
  });
}
