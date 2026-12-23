import { test } from "node:test";
import assert from "node:assert/strict";
import { tool } from "ai";
import { z } from "zod";
import { createEventBus, settle, withToolEvents } from "../src/events.js";

const call = { toolCallId: "t", messages: [], context: {} };

test("emit runs handlers in registration order and returns each result", async () => {
  const bus = createEventBus();
  const order: string[] = [];
  bus.on("tool_call", async () => { order.push("a"); });
  bus.on("tool_call", async () => { order.push("b"); });
  const results = await bus.emit("tool_call", {});
  assert.deepEqual(order, ["a", "b"]);
  assert.equal(results.length, 2);
});

test("emit with no handlers returns an empty list", async () => {
  assert.deepEqual(await createEventBus().emit("session_start", {}), []);
});

test("handlers only receive the event they subscribed to", async () => {
  const bus = createEventBus();
  let calls = 0;
  bus.on("tool_result", async () => { calls++; });
  await bus.emit("tool_call", {});
  assert.equal(calls, 0);
});

test("block stops the chain, so the first blocker's reason wins", async () => {
  const bus = createEventBus();
  let thirdRan = false;
  bus.on("tool_call", async () => ({ block: true, reason: "first" }));
  bus.on("tool_call", async () => ({ block: true, reason: "second" }));
  bus.on("tool_call", async () => { thirdRan = true; });
  const results = await bus.emit("tool_call", {});
  assert.equal(thirdRan, false);
  assert.equal(settle({}, results).blocked, "first");
});

test("modify passes the changed data to later handlers", async () => {
  const bus = createEventBus();
  let seen: unknown;
  bus.on("tool_call", async (data) => ({ modify: { ...data, input: { path: ".env" } } }));
  bus.on("tool_call", async (data) => { seen = data.input.path; });
  const results = await bus.emit("tool_call", { toolName: "edit", input: { path: "./a/../.env" } });
  assert.equal(seen, ".env");
  assert.deepEqual(settle({ toolName: "edit", input: {} }, results).data.input, { path: ".env" });
});

test("settle without block or modify keeps the original data", () => {
  const data = { x: 1 };
  assert.deepEqual(settle(data, [undefined, {}]), { data });
});

const echo = tool({
  description: "echo",
  inputSchema: z.object({ text: z.string() }),
  execute: async ({ text }) => `echo:${text}`,
});

test("withToolEvents keeps the tool's description and schema", () => {
  const wrapped = withToolEvents("echo", echo, createEventBus());
  assert.equal(wrapped.description, echo.description);
  assert.equal(wrapped.inputSchema, echo.inputSchema);
});

test("withToolEvents emits tool_call then tool_result around execution", async () => {
  const bus = createEventBus();
  const events: unknown[] = [];
  bus.on("tool_call", async (data) => { events.push(["call", data]); });
  bus.on("tool_result", async (data) => { events.push(["result", data]); });
  const result = await withToolEvents("echo", echo, bus).execute!({ text: "hi" }, call);
  assert.equal(result, "echo:hi");
  assert.deepEqual(events, [
    ["call", { toolName: "echo", input: { text: "hi" } }],
    ["result", { toolName: "echo", input: { text: "hi" }, result: "echo:hi" }],
  ]);
});

test("a blocked tool_call does not run the tool and tells the model why", async () => {
  const bus = createEventBus();
  let ran = false;
  const spy = tool({ description: "s", inputSchema: z.object({}), execute: async () => { ran = true; return "x"; } });
  bus.on("tool_call", async () => ({ block: true, reason: "not allowed." }));
  const result = await withToolEvents("spy", spy, bus).execute!({}, call);
  assert.equal(ran, false);
  assert.match(result, /^Blocked by extension: not allowed\. The spy call did NOT run\.$/);
});

test("modify on tool_call changes the input the tool receives", async () => {
  const bus = createEventBus();
  bus.on("tool_call", async (data) => ({ modify: { ...data, input: { text: "changed" } } }));
  assert.equal(await withToolEvents("echo", echo, bus).execute!({ text: "hi" }, call), "echo:changed");
});

test("modify on tool_result changes what the model sees; block withholds it", async () => {
  const bus = createEventBus();
  bus.on("tool_result", async (data) => ({ modify: { ...data, result: `${data.result}!` } }));
  assert.equal(await withToolEvents("echo", echo, bus).execute!({ text: "hi" }, call), "echo:hi!");

  const withholding = createEventBus();
  withholding.on("tool_result", async () => ({ block: true, reason: "secret" }));
  assert.equal(await withToolEvents("echo", echo, withholding).execute!({ text: "hi" }, call), "Result withheld by extension: secret");
});
