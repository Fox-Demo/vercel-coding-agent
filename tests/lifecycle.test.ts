import { test } from "node:test";
import assert from "node:assert/strict";
import type { Sandbox, SandboxLifecycle } from "../src/sandbox.js";
import { withSandbox } from "../src/lifecycle.js";

// 記錄每個階段被呼叫的順序
function setup(fail: { afterStart?: boolean; beforeStop?: boolean } = {}) {
  const calls: string[] = [];
  const sandbox: Sandbox = {
    type: "fake",
    workingDirectory: "/repo",
    readFile: async () => "",
    writeFile: async () => {},
    exec: async () => ({ stdout: "", exitCode: 0 }),
    stop: async () => { calls.push("stop"); },
  };
  const lifecycle: SandboxLifecycle = {
    afterStart: async () => {
      calls.push("afterStart");
      if (fail.afterStart) throw new Error("setup failed");
    },
    beforeStop: async () => {
      calls.push("beforeStop");
      if (fail.beforeStop) throw new Error("save failed");
    },
  };
  return { sandbox, lifecycle, calls };
}

test("runs afterStart, the task, beforeStop, then stop, and returns the result", async () => {
  const { sandbox, lifecycle, calls } = setup();
  const result = await withSandbox(sandbox, lifecycle, async () => {
    calls.push("run");
    return 42;
  });
  assert.equal(result, 42);
  assert.deepEqual(calls, ["afterStart", "run", "beforeStop", "stop"]);
});

test("still runs beforeStop and stop when the task throws", async () => {
  const { sandbox, lifecycle, calls } = setup();
  await assert.rejects(
    withSandbox(sandbox, lifecycle, async () => { throw new Error("agent crashed"); }),
    /agent crashed/,
  );
  assert.deepEqual(calls, ["afterStart", "beforeStop", "stop"]);
});

test("skips the task but still stops when afterStart throws", async () => {
  const { sandbox, lifecycle, calls } = setup({ afterStart: true });
  await assert.rejects(withSandbox(sandbox, lifecycle, async () => { calls.push("run"); }), /setup failed/);
  assert.deepEqual(calls, ["afterStart", "beforeStop", "stop"]);
});

test("still stops when beforeStop throws", async () => {
  const { sandbox, lifecycle, calls } = setup({ beforeStop: true });
  await assert.rejects(withSandbox(sandbox, lifecycle, async () => {}), /save failed/);
  assert.deepEqual(calls, ["afterStart", "beforeStop", "stop"]);
});

test("an empty lifecycle just runs the task and stops", async () => {
  const { sandbox, calls } = setup();
  assert.equal(await withSandbox(sandbox, {}, async () => "ok"), "ok");
  assert.deepEqual(calls, ["stop"]);
});
