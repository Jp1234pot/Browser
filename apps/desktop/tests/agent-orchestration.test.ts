import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { AgentTaskStore, actionFingerprint, classifyAgentFailure, irreversibleCheckpoint, isSafeToRetry, retryDelayMs } from "../src/main/agent-orchestration.ts";

test("failure classification separates transient browser/network faults from permanent denials and schema failures", () => {
  assert.equal(classifyAgentFailure(Object.assign(new Error("Navigation timed out"), { code: "ETIMEDOUT" })), "transient");
  assert.equal(classifyAgentFailure(new Error("Element ref is stale after navigation")), "transient");
  assert.equal(classifyAgentFailure(Object.assign(new Error("network blip"), { code: "ECONNRESET" })), "transient");
  assert.equal(classifyAgentFailure(Object.assign(new Error("Forbidden"), { code: "MCP_AUTH_403" })), "permanent");
  assert.equal(classifyAgentFailure(new Error("HTTP 404 not found")), "permanent");
  assert.equal(classifyAgentFailure(new Error("HTTP 401 unauthorized")), "permanent");
  assert.equal(classifyAgentFailure(new Error("Tool schema violation")), "permanent");
  assert.equal(classifyAgentFailure(new Error("Capability denied")), "permanent");
  assert.equal(classifyAgentFailure(new Error("Unknown browser failure")), "unknown");
});

test("adaptive retry is bounded and restricted to transient read-only operations", () => {
  assert.equal(isSafeToRetry({ failure: "transient", readOnly: true, attempt: 1 }), true);
  assert.equal(isSafeToRetry({ failure: "transient", readOnly: true, attempt: 3 }), false);
  assert.equal(isSafeToRetry({ failure: "transient", readOnly: false, attempt: 1 }), false);
  assert.equal(isSafeToRetry({ failure: "permanent", readOnly: true, attempt: 1 }), false);
  assert.deepEqual([retryDelayMs(1), retryDelayMs(2), retryDelayMs(3)], [250, 500, 1000]);
});

test("irreversible form, payment, upload and delete actions are checkpointed", () => {
  assert.equal(irreversibleCheckpoint("browser_click", { text: "Submit order" }), "checkout-payment");
  assert.equal(irreversibleCheckpoint("browser_click", { selector: "#submit-form" }), "form-submit");
  assert.equal(irreversibleCheckpoint("browser_fill", { selector: "input[type=file]", filename: "report.pdf" }), "file-upload");
  assert.equal(irreversibleCheckpoint("browser_click", { name: "Delete permanently" }), "delete");
  assert.equal(irreversibleCheckpoint("browser_click", {}, "submit button"), "form-submit");
  assert.equal(irreversibleCheckpoint("browser_click", {}, "Pay now"), "checkout-payment");
  assert.equal(irreversibleCheckpoint("browser_snapshot", {}), null);
});

test("action fingerprints are bound to tab, origin, action, target and form state", () => {
  const base = { tabId: "tab-a", origin: "https://shop.example", actionType: "browser_click", targetRef: "ref-7", formStateHash: "state-a" };
  const fingerprint = actionFingerprint(base);
  assert.equal(actionFingerprint(base), fingerprint);
  for (const key of Object.keys(base) as Array<keyof typeof base>) {
    assert.notEqual(actionFingerprint({ ...base, [key]: base[key] + "-changed" }), fingerprint);
  }
});

test("JSONL task state persists plan progress, visited URLs, pending checkpoints and errors", async t => {
  const directory = await mkdtemp(join(tmpdir(), "browser-agent-task-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = new AgentTaskStore(directory);
  const taskId = randomUUID();
  const created = await store.create("session-a", taskId);
  assert.equal(created.status, "running");
  await store.update(taskId, state => {
    state.planSteps.push({ id: "step-a", tool: "browser_navigate", argsHash: "abc", status: "completed", attempts: 1, updatedAt: Date.now() });
    state.completedStepIds.push("step-a");
    state.visitedUrls.push("https://example.com/");
    state.pendingCheckpoints.push({ id: "checkpoint-a", stepId: "step-b", kind: "form-submit", tool: "browser_click", target: "#submit", status: "pending", createdAt: Date.now() });
    state.lastError = { code: "ETIMEDOUT", message: "Navigation timed out", at: Date.now() };
  });
  const restarted = new AgentTaskStore(directory);
  const recovered = await restarted.get(taskId);
  assert.equal(recovered?.planSteps[0].status, "completed");
  assert.deepEqual(recovered?.completedStepIds, ["step-a"]);
  assert.deepEqual(recovered?.visitedUrls, ["https://example.com/"]);
  assert.equal(recovered?.pendingCheckpoints[0].status, "pending");
  assert.equal(recovered?.lastError?.code, "ETIMEDOUT");
});

test("resume updates the existing task identity and preserves durable progress", async t => {
  const directory = await mkdtemp(join(tmpdir(), "browser-agent-resume-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const first = new AgentTaskStore(directory);
  const task = await first.create("session-before", randomUUID(), "Submit the completed report after review.");
  await first.update(task.taskId, state => {
    state.status = "interrupted";
    state.planSteps.push({ id: "step-kept", tool: "browser_snapshot", argsHash: "hash", status: "completed", attempts: 1, updatedAt: Date.now() });
    state.completedStepIds.push("step-kept");
    state.pendingCheckpoints.push({ id: "checkpoint-kept", stepId: "step-next", kind: "form-submit", tool: "browser_click", target: "#submit", status: "approved", createdAt: Date.now() });
    state.actionFingerprints.push("fingerprint-kept");
  });
  const nextRunId = randomUUID();
  await first.resume(task.taskId, "session-after", nextRunId);
  const restarted = new AgentTaskStore(directory);
  const resumed = await restarted.get(task.taskId);
  assert.equal(resumed?.taskId, task.taskId);
  assert.equal(resumed?.runId, nextRunId);
  assert.equal(resumed?.sessionId, "session-after");
  assert.equal(resumed?.goal, "Submit the completed report after review.");
  assert.equal(resumed?.status, "running");
  assert.deepEqual(resumed?.completedStepIds, ["step-kept"]);
  assert.equal(resumed?.pendingCheckpoints[0].id, "checkpoint-kept");
  assert.deepEqual(resumed?.actionFingerprints, ["fingerprint-kept"]);
});

test("startup recovery marks unfinished tasks interrupted without discarding pending checkpoints", async t => {
  const directory = await mkdtemp(join(tmpdir(), "browser-agent-recovery-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const first = new AgentTaskStore(directory);
  const task = await first.create("session-b", randomUUID());
  await first.update(task.taskId, state => state.pendingCheckpoints.push({ id: "cp", stepId: "s", kind: "delete", tool: "browser_click", target: "#delete", status: "pending", createdAt: Date.now() }));
  const restarted = new AgentTaskStore(directory);
  await restarted.recoverInterrupted();
  const recovered = await restarted.get(task.taskId);
  assert.equal(recovered?.status, "interrupted");
  assert.equal(recovered?.lastError?.code, "PROCESS_RESTARTED");
  assert.equal(recovered?.pendingCheckpoints.length, 1);
});
