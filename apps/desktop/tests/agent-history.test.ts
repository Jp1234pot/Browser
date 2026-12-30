import test from "node:test";
import assert from "node:assert/strict";
import { repairToolHistory } from "../src/main/agent-history.ts";

test("repairs interrupted OpenAI tool calls before the next user message", () => {
  const messages = [
    { role: "system", content: "policy" },
    { role: "assistant", tool_calls: [{ id: "a" }, { id: "b" }] },
    { role: "tool", tool_call_id: "a", content: "done" },
    { role: "user", content: "continue" }
  ];
  repairToolHistory(messages);
  assert.deepEqual(messages[2], { role: "tool", tool_call_id: "a", content: "done" });
  const interrupted = messages[3] as { role: string; tool_call_id?: string };
  assert.equal(interrupted.role, "tool");
  assert.equal(interrupted.tool_call_id, "b");
  assert.equal(messages[4].role, "user");
});

test("repairs interrupted Anthropic tool uses with an error result", () => {
  const messages = [
    { role: "system", content: "policy" },
    { role: "assistant", content: [{ type: "tool_use", id: "tool-1", name: "browser_click", input: {} }] }
  ];
  repairToolHistory(messages);
  assert.equal(messages.length, 3);
  const result = messages[2] as { content: Array<Record<string, unknown>> };
  assert.equal(result.content[0].type, "tool_result");
  assert.equal(result.content[0].tool_use_id, "tool-1");
  assert.equal(result.content[0].is_error, true);
});

test("preserves complete tool-call groups when trimming history", () => {
  const messages = [
    { role: "system", content: "policy" },
    { role: "user", content: "first" },
    { role: "assistant", tool_calls: [{ id: "old-call" }] },
    { role: "tool", tool_call_id: "old-call", content: "done" },
    { role: "assistant", content: "first answer" },
    { role: "user", content: "second" },
    { role: "assistant", content: "second answer" },
    { role: "user", content: "third" }
  ];
  repairToolHistory(messages, 4);
  assert.equal(messages[0].role, "system");
  assert.equal(messages.some(message => "tool_call_id" in message && message.tool_call_id === "old-call"), false);
  assert.equal(messages.length <= 5, true);
});

test("keeps an incomplete history valid even when trimming cannot meet the requested size", () => {
  const messages = [
    { role: "system", content: "policy" },
    { role: "assistant", tool_calls: [{ id: "a" }, { id: "b" }] }
  ];
  repairToolHistory(messages, 1);
  const calls = messages.filter(message => message.role === "tool") as Array<{ tool_call_id: string }>;
  assert.deepEqual(calls.map(message => message.tool_call_id), ["a", "b"]);
});
