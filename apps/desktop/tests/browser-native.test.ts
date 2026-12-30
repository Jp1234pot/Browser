import test from "node:test";
import assert from "node:assert/strict";
import { classifyNavigationError, isRefGenerationCurrent, resolveTabTarget } from "../src/main/browser-native.ts";

const generation = "123e4567-e89b-12d3-a456-426614174000";

test("document refs are scoped to their originating document generation", () => {
  const current = "br-" + generation + "-17";
  const stale = "br-123e4567-e89b-12d3-a456-426614174001-17";
  assert.equal(isRefGenerationCurrent(current, generation), true);
  assert.equal(isRefGenerationCurrent(stale, generation), false);
  assert.equal(isRefGenerationCurrent("br-17", generation), false);
});

test("navigation errors distinguish transient, permanent and unknown failures", () => {
  assert.equal(classifyNavigationError(Object.assign(new Error("timed out"), { code: "ERR_TIMED_OUT" })).kind, "transient");
  assert.equal(classifyNavigationError(Object.assign(new Error("invalid URL"), { code: "ERR_INVALID_URL" })).kind, "permanent");
  assert.equal(classifyNavigationError(new Error("unclassified failure")).kind, "unknown");
});

test("multi-tab targeting selects an explicit tab or validated active fallback", () => {
  const tabs = ["agent-a", "agent-b", "agent-c"];
  assert.equal(resolveTabTarget(tabs, "agent-b", "agent-a"), "agent-b");
  assert.equal(resolveTabTarget(tabs, undefined, "agent-c"), "agent-c");
  assert.throws(() => resolveTabTarget(tabs, "user-tab", "agent-a"), /Unknown Agent tab/);
  assert.throws(() => resolveTabTarget(tabs, undefined), /Unknown Agent tab/);
});
