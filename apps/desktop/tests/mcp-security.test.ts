import test from "node:test";
import assert from "node:assert/strict";
import { consumeCapability, hashArguments, issueCapability, pendingCapabilityCount, revokeCapabilities } from "../src/main/mcp-security.ts";

function binding(runId = "run-1", now = 1000) {
  return {
    runId,
    origin: "https://mcp.example",
    toolNamespace: "server-1:lookup",
    argsHash: hashArguments({ query: "browser" }),
    expiresAt: now + 10000
  };
}

test("capability grants are bound to one invocation context and consumed once", () => {
  const now = 1000;
  const value = binding("run-a", now);
  const token = issueCapability(value, now);
  const expected = { runId: value.runId, origin: value.origin, toolNamespace: value.toolNamespace, argsHash: value.argsHash };
  assert.equal(consumeCapability(token, expected, now + 1), true);
  assert.equal(consumeCapability(token, expected, now + 2), false);
});

test("capability mismatch consumes the grant and fails closed", () => {
  const now = 1000;
  const value = binding("run-a", now);
  const token = issueCapability(value, now);
  assert.equal(consumeCapability(token, { ...value, runId: "run-b" }, now + 1), false);
  assert.equal(consumeCapability(token, value, now + 2), false);
});

test("expired grants cannot be consumed or issued", () => {
  const now = 1000;
  const value = binding("run-a", now);
  const token = issueCapability(value, now);
  const expected = { runId: value.runId, origin: value.origin, toolNamespace: value.toolNamespace, argsHash: value.argsHash };
  assert.equal(consumeCapability(token, expected, now + 11000), false);
  assert.throws(() => issueCapability({ ...value, expiresAt: now }, now), /Invalid or expired/);
});

test("issuing a grant prunes expired entries and run revocation removes remaining grants", () => {
  const now = 1000;
  issueCapability(binding("run-a", now), now);
  assert.equal(pendingCapabilityCount(), 1);
  issueCapability(binding("run-b", now + 20000), now + 20000);
  assert.equal(pendingCapabilityCount(), 1);
  revokeCapabilities("run-b");
  assert.equal(pendingCapabilityCount(), 0);
});
