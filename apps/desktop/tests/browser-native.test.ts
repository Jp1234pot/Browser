import test from "node:test";
import assert from "node:assert/strict";
import { classifyNavigationError, isRefGenerationCurrent, nativeBrowserTools, resolveTabTarget } from "../src/main/browser-native.ts";
import { validateToolArguments } from "../src/main/mcp-security.ts";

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
  assert.equal(classifyNavigationError(new Error("ERR_TIMED_OUT: load failed")).kind, "transient");
  assert.equal(classifyNavigationError(new Error("ERR_CERT_AUTHORITY_INVALID")).kind, "permanent");
  assert.equal(classifyNavigationError(new Error("unclassified failure")).kind, "unknown");
});

test("multi-tab targeting selects an explicit tab or validated active fallback", () => {
  const tabs = ["agent-a", "agent-b", "agent-c"];
  assert.equal(resolveTabTarget(tabs, "agent-b", "agent-a"), "agent-b");
  assert.equal(resolveTabTarget(tabs, undefined, "agent-c"), "agent-c");
  assert.throws(() => resolveTabTarget(tabs, "user-tab", "agent-a"), /Unknown Agent tab/);
  assert.throws(() => resolveTabTarget(tabs, undefined), /Unknown Agent tab/);
});

test("native target schemas require a reference or a supported fallback and reject extra keys", () => {
  const click = nativeBrowserTools.find(tool => tool.name === "browser_click");
  assert.ok(click);
  const inputSchema = click.input_schema as Record<string, unknown>;
  assert.equal(validateToolArguments({ refId: "br-123e4567-e89b-12d3-a456-426614174000-1" }, inputSchema), undefined);
  assert.equal(validateToolArguments({ selector: "button.save" }, inputSchema), undefined);
  assert.match(validateToolArguments({}, inputSchema) ?? "", /does not match any allowed schema/);
  assert.match(validateToolArguments({ selector: "button", unexpected: true }, inputSchema) ?? "", /Unknown argument/);
});
