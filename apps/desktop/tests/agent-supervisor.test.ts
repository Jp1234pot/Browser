import test from "node:test";
import assert from "node:assert/strict";
import { AgentRunSupervisor } from "../src/main/agent-supervisor.ts";

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

test("supervisor leases enforce one active run per session and release idempotently", () => {
  const supervisor = new AgentRunSupervisor({ maxActiveRuns: 2 });
  const lease = supervisor.start("session-a", "run-a");
  assert.equal(supervisor.activeCount, 1);
  assert.throws(() => supervisor.start("session-a", "run-b"), /already active/);
  lease.finish();
  lease.finish();
  assert.equal(supervisor.activeCount, 0);
  const next = supervisor.start("session-a", "run-c");
  next.finish();
});

test("supervisor enforces tool-call, tool-output, and assistant-output budgets", () => {
  const supervisor = new AgentRunSupervisor({
    maxToolCalls: 1,
    maxToolOutputChars: 5,
    maxAssistantChars: 5
  });
  const calls = supervisor.start("calls", "run-calls");
  assert.equal(calls.recordToolCall(), 1);
  assert.throws(() => calls.recordToolCall(), /tool-call budget/);
  assert.equal(calls.signal.aborted, true);
  calls.finish();

  const output = supervisor.start("output", "run-output");
  assert.equal(output.recordToolOutput(5), 5);
  assert.throws(() => output.recordToolOutput(1), /tool-output budget/);
  output.finish();

  const assistant = supervisor.start("assistant", "run-assistant");
  assert.equal(assistant.recordAssistantOutput(5), 5);
  assert.throws(() => assistant.recordAssistantOutput(1), /output budget/);
  assistant.finish();
});

test("supervisor cancellation aborts the active run and removes it on finish", () => {
  const supervisor = new AgentRunSupervisor();
  const lease = supervisor.start("session-a", "run-a");
  assert.equal(supervisor.cancel("session-a", "user stop"), true);
  assert.equal(lease.signal.aborted, true);
  assert.throws(() => lease.check(), /user stop/);
  lease.finish();
  assert.equal(supervisor.cancel("session-a"), false);
});

test("supervisor shutdown cancels every active run", () => {
  const supervisor = new AgentRunSupervisor();
  const first = supervisor.start("first", "run-first");
  const second = supervisor.start("second", "run-second");
  supervisor.cancelAll("shutdown");
  assert.equal(first.signal.aborted, true);
  assert.equal(second.signal.aborted, true);
  first.finish();
  second.finish();
  assert.equal(supervisor.activeCount, 0);
});

test("supervisor enforces a hard wall-clock deadline", async () => {
  const supervisor = new AgentRunSupervisor({ deadlineMs: 20 });
  const lease = supervisor.start("session-a", "run-a");
  await delay(35);
  assert.equal(lease.signal.aborted, true);
  assert.throws(() => lease.check(), /active-time budget/);
  lease.finish();
});

test("supervisor validates identities and capacity", () => {
  const supervisor = new AgentRunSupervisor({ maxActiveRuns: 1 });
  assert.throws(() => supervisor.start("", "run-a"), /Invalid agent run identity/);
  const first = supervisor.start("first", "run-first");
  assert.throws(() => supervisor.start("second", "run-second"), /active agent run limit/);
  first.finish();
});

test("approval pauses do not consume the active run deadline", async () => {
  const supervisor = new AgentRunSupervisor({ deadlineMs: 100, maxActiveRuns: 1, maxToolCalls: 2, maxToolOutputChars: 1000, maxAssistantChars: 1000 });
  const lease = supervisor.start("session", "run");
  lease.pauseDeadline();
  await delay(140);
  assert.equal(lease.signal.aborted, false);
  lease.resumeDeadline();
  await delay(25);
  assert.equal(lease.signal.aborted, false);
  lease.finish();
  assert.equal(supervisor.activeCount, 0);
});

test("active-time deadline still aborts after a pause is resumed", async () => {
  const supervisor = new AgentRunSupervisor({ deadlineMs: 100, maxActiveRuns: 1, maxToolCalls: 2, maxToolOutputChars: 1000, maxAssistantChars: 1000 });
  const lease = supervisor.start("session", "run");
  await delay(55);
  lease.pauseDeadline();
  await delay(100);
  lease.resumeDeadline();
  await delay(70);
  assert.equal(lease.signal.aborted, false);
  await delay(60);
  assert.equal(lease.signal.aborted, true);
  lease.finish();
});
