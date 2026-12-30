import test from "node:test";
import assert from "node:assert/strict";
import { AgentCassette } from "../src/main/agent-cassette.ts";

test("agent cassette preserves event order and verifies its hash chain", () => {
  const cassette = new AgentCassette("session-a", "run-a");
  cassette.appendEvent({ type: "token", text: "hello" });
  cassette.appendToolCall({
    callId: "call-a", tool: "browser_read_page", origin: "https://example.com",
    argsHash: "a".repeat(64), arguments: { maxChars: 5000 }, schemaHash: "b".repeat(64)
  });
  cassette.appendToolResult({ callId: "call-a", resultHash: "c".repeat(64), result: { text: "page" } });
  cassette.appendEvent({ type: "done" });
  assert.equal(cassette.verify(), true);
  const restored = AgentCassette.parse(cassette.serialize());
  assert.equal(restored.sessionId, "session-a");
  assert.equal(restored.runId, "run-a");
  assert.deepEqual(restored.events(), [{ type: "token", text: "hello" }, { type: "done" }]);
});

test("agent cassette rejects tampered records", () => {
  const cassette = new AgentCassette("session-a", "run-a");
  cassette.appendEvent({ type: "token", text: "original" });
  const value = JSON.parse(cassette.serialize());
  value.records[0].payload.event.text = "tampered";
  assert.throws(() => AgentCassette.parse(JSON.stringify(value)), /integrity verification failed/);
});

test("agent cassette enforces a bounded payload size without breaking the chain", () => {
  const cassette = new AgentCassette("session-a", "run-a");
  cassette.appendEvent({ type: "token", text: "x".repeat(17 * 1024 * 1024) });
  assert.equal(cassette.truncated, true);
  assert.equal(cassette.events().length, 0);
  assert.equal(cassette.verify(), true);
});
