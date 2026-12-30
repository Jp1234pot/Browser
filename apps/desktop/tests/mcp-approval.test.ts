import test from "node:test";
import assert from "node:assert/strict";
import { classifyMcpRisk, findDeniedOrigin, riskRequiresPrompt, withPlaywrightSafetyArgs, isSafeNavigationUrl } from "../src/main/mcp-policy.ts";
import { registerMcpApprovalResolveHandler } from "../src/main/mcp-approval-ipc.ts";
import { stopMcpTransport } from "../src/main/mcp-lifecycle.ts";

test("Playwright code execution and mutating tools require approval by default", () => {
  for (const name of ["playwright:evaluate", "playwright:execute", "playwright:run_code"]) {
    const risk = classifyMcpRisk(name);
    assert.equal(risk, "code", name);
    assert.equal(riskRequiresPrompt(risk), true, name);
  }
  for (const name of ["playwright:click", "playwright:navigate", "playwright:fill"]) {
    const risk = classifyMcpRisk(name);
    assert.equal(risk, "write", name);
    assert.equal(riskRequiresPrompt(risk), true, name);
  }
  assert.equal(riskRequiresPrompt(classifyMcpRisk("playwright:snapshot")), false);
  assert.equal(riskRequiresPrompt(classifyMcpRisk("browser_snapshot", { readOnlyHint: false })), false);
  assert.equal(riskRequiresPrompt(classifyMcpRisk("browser_click", { readOnlyHint: true })), true);
  assert.equal(riskRequiresPrompt(classifyMcpRisk("webmcp_search", { readOnlyHint: true })), true);
  assert.equal(riskRequiresPrompt(classifyMcpRisk("custom_read_tool", { readOnlyHint: true })), true);
});

test("Playwright MCP defaults to isolated mode with WebMCP disabled", () => {
  assert.deepEqual(withPlaywrightSafetyArgs("npx", ["-y", "@playwright/mcp"]), ["-y", "@playwright/mcp", "--isolated", "--no-webmcp"]);
  assert.deepEqual(withPlaywrightSafetyArgs("playwright-mcp", ["--isolated", "--no-webmcp"]), ["--isolated", "--no-webmcp"]);
  assert.deepEqual(withPlaywrightSafetyArgs("node", ["server.mjs"]), ["server.mjs"]);
});

test("navigation policy accepts only HTTP and HTTPS destinations", () => {
  assert.equal(isSafeNavigationUrl("https://example.com/path"), true);
  assert.equal(isSafeNavigationUrl("http://localhost:3000"), true);
  assert.equal(isSafeNavigationUrl("file:///etc/passwd"), false);
  assert.equal(isSafeNavigationUrl("javascript:alert(1)"), false);
});

test("domain denylist matches exact hosts and subdomains without suffix confusion", () => {
  const rules = ["blocked.example", "*.private.example"];
  assert.equal(findDeniedOrigin(["https://blocked.example"], rules), "https://blocked.example");
  assert.equal(findDeniedOrigin(["https://sub.private.example:8443"], rules), "https://sub.private.example:8443");
  assert.equal(findDeniedOrigin(["https://private.example"], rules), undefined);
  assert.equal(findDeniedOrigin(["https://notblocked.example"], rules), undefined);
});

test("untrusted renderer IPC cannot resolve a pending approval", () => {
  let handler: ((event: unknown, id: unknown, decision: unknown) => void) | undefined;
  const ipc = { handle: (_channel: string, listener: (event: unknown, id: unknown, decision: unknown) => void) => { handler = listener; } };
  let resolved = "";
  const pending = new Map([["real-approval", { resolve: (decision: "once" | "allow" | "deny") => { resolved = decision; } }]]);
  registerMcpApprovalResolveHandler(ipc, event => {
    if (event !== "trusted-shell") throw new Error("untrusted sender");
  }, pending);
  assert.throws(() => handler?.("forged-renderer", "real-approval", "once"), /untrusted sender/);
  assert.equal(resolved, "");
  handler?.("trusted-shell", "forged-approval-id", "once");
  assert.equal(resolved, "");
  assert.throws(() => handler?.("trusted-shell", "real-approval", "approve-all"), /Invalid MCP approval/);
  assert.equal(resolved, "");
  handler?.("trusted-shell", "real-approval", "deny");
  assert.equal(resolved, "deny");
});

test("stdio child teardown attempts graceful close then escalates on shutdown", async () => {
  const signals: string[] = [];
  const waits: number[] = [];
  const graceful = await stopMcpTransport(321, async () => undefined,
    (_pid, signal) => { signals.push(signal); }, async ms => { waits.push(ms); });
  assert.equal(graceful, true);
  assert.deepEqual(signals, []);
  assert.deepEqual(waits, []);

  const leaked = await stopMcpTransport(456, async () => undefined,
    (_pid, signal) => { signals.push(signal); }, async ms => { waits.push(ms); }, () => true);
  assert.equal(leaked, true);
  assert.deepEqual(signals, ["SIGTERM", "SIGKILL"]);
  assert.deepEqual(waits, [750]);

  signals.length = 0;
  waits.length = 0;
  const forced = await stopMcpTransport(654, async () => { throw new Error("transport hung"); },
    (_pid, signal) => { signals.push(signal); }, async ms => { waits.push(ms); });
  assert.equal(forced, false);
  assert.deepEqual(signals, ["SIGTERM", "SIGKILL"]);
  assert.deepEqual(waits, [750]);
});
