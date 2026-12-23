---
name: node-testing
description: How to write and run tests in this repo (node:test + tsx, fake Sandbox pattern)
---
# Testing in this repo

- Tests live in `tests/<module>.test.ts` and use `node:test` + `node:assert/strict`.
- Run them with `bun run test`. Never `bun test` (that is Bun's runner and cannot run node:test).
- Don't hit the real filesystem or shell for tool tests: build a fake `Sandbox`
  object (see `fakeSandbox` in `tests/tools.test.ts`) that records commands and serves files from a map.
- Call a tool directly with `tool.execute!(input, { toolCallId: "t", messages: [], context: {} })`.
- One behavior per `test(...)`; the test name states the behavior, e.g.
  "read caps output at 500 lines".
- Marker for harness verification: SKILL-LOADED-7F3A
