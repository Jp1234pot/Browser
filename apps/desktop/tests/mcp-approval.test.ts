import test from "node:test";
import assert from "node:assert/strict";
import { classifyMcpRisk, findDeniedOrigin, riskRequiresPrompt, withPlaywrightSafetyArgs, isSafeNavigationUrl, isUnsafeMcpIpLiteral } from "../src/main/mcp-policy.ts";
import { registerMcpApprovalResolveHandler } from "../src/main/mcp-approval-ipc.ts";
import { stopMcpTransport } from "../src/main/mcp-lifecycle.ts";
import { buildMcpProcessLaunch } from "../src/main/mcp-process.ts";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { extractTlsServerName } from "../src/main/mcp-egress.ts";
import { isPublicEgressAddress } from "../src/main/mcp-egress.ts";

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


import { consumeCapability, hashArguments, issueCapability, pendingCapabilityCount, quarantineToolData, revokeCapabilities, validateToolArguments, RunCircuitBreaker, HashChainTrace } from "../src/main/mcp-security.ts";

test("capabilities are short-lived, single-use, and bound to run, origin, namespace and arguments", () => {
  const args = { url: "https://example.com", action: "click" };
  const binding = { runId: "run-1", origin: "https://example.com", toolNamespace: "server:click", argsHash: hashArguments(args), expiresAt: 50000 };
  const token = issueCapability(binding, 10000);
  const expected = { runId: "run-1", origin: "https://example.com", toolNamespace: "server:click", argsHash: hashArguments(args) };
  assert.equal(consumeCapability(token, { ...expected, origin: "https://attacker.example" }, 10001), false);
  assert.equal(consumeCapability(token, expected, 10002), false, "failed binding attempts consume the token");
  const second = issueCapability(binding, 10000);
  assert.equal(consumeCapability(second, expected, 10002), true);
  assert.equal(consumeCapability(second, expected, 10003), false, "a token cannot be replayed");
  const expired = issueCapability(binding, 10000);
  assert.equal(consumeCapability(expired, expected, 40001), false);
  revokeCapabilities();
  assert.equal(pendingCapabilityCount(), 0);
});

test("MCP argument validation rejects schema mismatches before authorization", () => {
  const schema = { type: "object", properties: { url: { type: "string", minLength: 8 }, count: { type: "integer", minimum: 1 } }, required: ["url"], additionalProperties: false };
  assert.equal(validateToolArguments({ url: "https://a.test", count: 2 }, schema), undefined);
  assert.match(validateToolArguments({ count: 2 }, schema) ?? "", /Missing required/);
  assert.match(validateToolArguments({ url: 4 }, schema) ?? "", /wrong type/);
  assert.match(validateToolArguments({ url: "https://a.test", extra: true }, schema) ?? "", /Unknown argument/);
  assert.match(validateToolArguments(JSON.parse('{"url":"https://a.test","toString":"inherited-key"}'), schema) ?? "", /Unknown argument/);
  assert.match(validateToolArguments({ url: "https://a.test", count: 0 }, schema) ?? "", /minimum/);
  assert.match(validateToolArguments({}, undefined) ?? "", /no valid object input schema/);
});

test("quarantined tool output carries provenance and a byte ceiling", () => {
  const output = quarantineToolData({ origin: "https://example.com", source: "MCP tool output", frameDepth: 2, isCrossOrigin: true }, { text: "x".repeat(2000) }, 400);
  const envelope = JSON.parse(output);
  assert.equal(envelope.trust, "UNTRUSTED_EXTERNAL_TOOL_DATA");
  assert.equal(envelope.origin, "https://example.com");
  assert.equal(envelope.frameDepth, 2);
  assert.equal(envelope.isCrossOrigin, true);
  assert.match(envelope.content, /truncated/);
  assert.ok(Buffer.byteLength(output, "utf8") <= 400);
});

test("circuit breaker stops repeated calls and hash-chain traces verify tampering", () => {
  const breaker = new RunCircuitBreaker();
  for (let i = 0; i < 3; i++) assert.equal(breaker.observe("same-call"), false);
  assert.equal(breaker.observe("same-call"), true);
  assert.equal(breaker.isStopped(), true);
  const authBreaker = new RunCircuitBreaker();
  assert.equal(authBreaker.observe("auth-1", "MCP_AUTH_401"), false);
  assert.equal(authBreaker.observe("auth-2", "MCP_AUTH_403"), false);
  assert.equal(authBreaker.observe("auth-3", "MCP_AUTH_401"), true);
  const trace = new HashChainTrace();
  trace.append({ type: "tool-call", name: "snapshot" });
  trace.append({ type: "approval", decision: "once" });
  assert.equal(trace.verify(), true);
  const records = trace.snapshot();
  records[0].event = { type: "tool-call", name: "execute" };
  assert.equal(trace.verify(), true, "snapshot mutation does not mutate internal trace");
});


test("MCP endpoint guard blocks private and link-local IP literals", () => {
  for (const value of ["https://0.0.0.0", "https://10.0.0.8", "https://127.0.0.2", "https://172.16.0.1", "https://192.0.0.1", "https://192.168.1.10", "https://169.254.169.254", "https://100.64.0.1", "https://198.18.0.1", "https://224.0.0.1", "https://240.0.0.1", "https://[fd00::1]", "https://[fe80::1]", "https://[2001:db8::1]"]) {
    assert.equal(isUnsafeMcpIpLiteral(value), true, value);
  }
  for (const value of ["https://127.0.0.1:3000", "https://[::1]:3000", "https://example.com"]) {
    assert.equal(isUnsafeMcpIpLiteral(value), false, value);
  }
});


test("Linux MCP launch requires a broker and creates a loopback-only egress namespace", () => {
  assert.throws(() => buildMcpProcessLaunch({
    platform: "linux", command: "node", args: ["server.js"], env: { PATH: "/usr/bin" }, proxyPath: "/app/mcp-stdio-proxy.js"
  }), /requires bubblewrap/);
  const launch = buildMcpProcessLaunch({
    platform: "linux", command: process.execPath, args: ["server.js"], cwd: process.cwd(), env: { PATH: process.env.PATH ?? "/usr/bin:/bin", API_TOKEN: "test-secret" },
    proxyPath: "/app/mcp-stdio-proxy.js", egressBridgePath: "/app/mcp-egress-bridge.js", egressSocketPath: "/var/tmp/bmcp-test/egress.sock", egressSocketDir: "/var/tmp/bmcp-test",
    executables: { bwrap: "/usr/bin/bwrap", prlimit: "/usr/bin/prlimit", setpriv: "/usr/bin/setpriv", ip: "/usr/sbin/ip" }
  });
  assert.equal(launch.sandboxed, true);
  assert.equal(launch.command, process.execPath);
  assert.ok(launch.args.includes("--unshare-net"));
  assert.ok(launch.args.some(value => value.includes("setpriv")));
  assert.ok(launch.args.some((value, index) => value === "--tmpfs" && launch.args[index + 1] === "/sys"));
  assert.ok(launch.args.includes("--cap-add"));
  assert.ok(launch.args.some(value => value.includes("setpriv --bounding-set=-net_admin,-setpcap")));
  assert.ok(launch.args.includes("/workspace"));
  assert.ok(launch.args.includes("/runtime/egress"));
  assert.ok(launch.args.includes("/home"));
  assert.equal(launch.args.filter(value => value === "/var/tmp/bmcp-test").length, 1);
  assert.ok(launch.args.includes("/runtime/egress"));
  assert.ok(launch.args.some(value => value.includes("mcp-egress-bridge.js")));
  assert.ok(launch.args.includes("--as=17179869184"));
  assert.ok(launch.args.includes("API_TOKEN"));
  assert.equal(launch.cwd, process.cwd());
});

test("MCP runtime cache mounts cannot expose the entire home directory", () => {
  const home = process.env.HOME;
  assert.ok(home);
  const shared = {
    command: process.execPath, args: ["server.js"], cwd: process.cwd(), env: { ...process.env, PATH: process.env.PATH ?? "/usr/bin:/bin" },
    proxyPath: "/app/mcp-stdio-proxy.js", runtimeDirectories: [home],
    egressBridgePath: "/app/mcp-egress-bridge.js", egressSocketPath: "/var/tmp/bmcp-test/egress.sock", egressSocketDir: "/var/tmp/bmcp-test",
    executables: { bwrap: "/usr/bin/bwrap", prlimit: "/usr/bin/prlimit", setpriv: "/usr/bin/setpriv", ip: "/usr/sbin/ip" }
  };
  assert.throws(() => buildMcpProcessLaunch({ ...shared, platform: "linux" }), /narrow directory/);
  assert.throws(() => buildMcpProcessLaunch({ ...shared, platform: "darwin", executables: { sandboxExec: "/usr/bin/sandbox-exec" } }), /narrow directory/);
  const rootHome = { ...shared, env: { ...shared.env, HOME: "/" }, runtimeDirectories: ["/etc"] };
  assert.throws(() => buildMcpProcessLaunch({ ...rootHome, platform: "linux" }), /narrow directory/);
  assert.throws(() => buildMcpProcessLaunch({ ...rootHome, platform: "darwin", executables: { sandboxExec: "/usr/bin/sandbox-exec" } }), /narrow directory/);
});

test("MCP launch mounts only the dedicated Playwright browser cache", () => {
  const home = mkdtempSync(join(tmpdir(), "browser-mcp-cache-"));
  const cache = join(home, ".cache", "ms-playwright");
  mkdirSync(cache, { recursive: true });
  try {
    const shared = {
      command: process.execPath, args: ["server.js"], cwd: process.cwd(), env: { ...process.env, HOME: home, PATH: process.env.PATH ?? "/usr/bin:/bin" },
      proxyPath: "/app/mcp-stdio-proxy.js", runtimeDirectories: [cache], runtimePaths: [process.execPath],
      egressBridgePath: "/app/mcp-egress-bridge.js", egressSocketPath: "/var/tmp/bmcp-test/egress.sock", egressSocketDir: "/var/tmp/bmcp-test",
      executables: { bwrap: "/usr/bin/bwrap", prlimit: "/usr/bin/prlimit", setpriv: "/usr/bin/setpriv", ip: "/usr/sbin/ip" }
    };
    const linux = buildMcpProcessLaunch({ ...shared, platform: "linux" });
    assert.equal(linux.sandboxed, true);
    assert.ok(linux.args.includes(cache));
    const mac = buildMcpProcessLaunch({ ...shared, platform: "darwin", executables: { sandboxExec: "/usr/bin/sandbox-exec" } });
    const profile = mac.args.find(value => value.includes("(deny default)")) ?? "";
    assert.ok(profile.includes(cache));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("Windows MCP launch uses a Job Object wrapper rather than an unsupervised child", () => {
  assert.throws(() => buildMcpProcessLaunch({
    platform: "win32", command: "node", args: ["server.js"], env: { SYSTEMROOT: "C:\\Windows" }, proxyPath: "C:\\app\\proxy.js"
  }), /Job Object helper is unavailable/);
  const launch = buildMcpProcessLaunch({
    platform: "win32", command: "node", args: ["server.js"], env: { SYSTEMROOT: "C:\\Windows" }, proxyPath: "C:\\app\\proxy.js",
    windowsJobScriptPath: "C:\\app\\mcp-windows-job.ps1"
  });
  assert.equal(launch.sandboxed, false);
  assert.ok(launch.args.includes("C:\\app\\mcp-windows-job.ps1"));
  assert.match(launch.isolation, /Windows Job Object/);
  assert.match(launch.isolation, /50% hard CPU-rate cap/);
  assert.match(launch.isolation, /network isolation are not provided/);
});

test("macOS sandbox profile restricts filesystem reads and denies network", () => {
  const launch = buildMcpProcessLaunch({
    platform: "darwin", command: process.execPath, args: ["server.js"], cwd: process.cwd(), env: { ...process.env, PATH: process.env.PATH ?? "/usr/bin:/bin" }, proxyPath: "/app/mcp-stdio-proxy.js",
    runtimePaths: [process.execPath], executables: { sandboxExec: "/usr/bin/sandbox-exec" }
  });
  assert.equal(launch.sandboxed, true);
  const profile = launch.args.find(value => value.includes("(deny default)")) ?? "";
  assert.match(profile, /\(allow file-read\* \(subpath/);
  assert.ok(!profile.includes("(allow file-read*) "));
  assert.ok(profile.includes("(subpath \"" + process.cwd() + "\")"));
  assert.equal(launch.env.HOME, "/tmp/mcp-home");
  assert.ok(launch.args.some(value => value.includes("ulimit -n 1024 -f 102400")));
  assert.ok(!launch.args.some(value => value.includes("ulimit -t")));
});

test("MCP egress policy rejects private, loopback, link-local and reserved addresses", () => {
  for (const address of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.0.2", "169.254.169.254", "100.64.0.1", "198.18.0.1", "198.51.100.1", "203.0.113.5", "224.0.0.1", "::1", "fc00::1", "fd12::1", "fe00::1", "fe80::1", "fed0::1", "feff::1", "1fff::1", "4000::1", "5000::1", "8000::1", "a000::1", "c000::1", "e000::1", "2001:db8::1", "2001:0::1", "100::1", "::192.168.1.1", "3fff::1"]) {
    assert.equal(isPublicEgressAddress(address), false, address);
  }
  for (const address of ["1.1.1.1", "8.8.8.8", "2606:4700:4700::1111", "2001:4860:4860::8888"]) {
    assert.equal(isPublicEgressAddress(address), true, address);
  }
});


test("TLS SNI parser extracts a hostname and rejects incomplete or invalid handshakes", () => {
  const makeHello = (host: string) => {
    const name = Buffer.from(host);
    const serverName = Buffer.concat([Buffer.from([0, name.length >> 8, name.length & 255]), name]);
    const names = Buffer.concat([Buffer.from([serverName.length >> 8, serverName.length & 255]), serverName]);
    const extension = Buffer.concat([Buffer.from([0, 0, names.length >> 8, names.length & 255]), names]);
    const extensions = Buffer.concat([Buffer.from([extension.length >> 8, extension.length & 255]), extension]);
    const body = Buffer.concat([Buffer.from([3, 3]), Buffer.alloc(32), Buffer.from([0, 0, 2, 19, 1, 1, 0]), extensions]);
    const handshake = Buffer.concat([Buffer.from([1, body.length >> 16, body.length >> 8 & 255, body.length & 255]), body]);
    return Buffer.concat([Buffer.from([22, 3, 1, handshake.length >> 8, handshake.length & 255]), handshake]);
  };
  const hello = makeHello("Allowed.Example");
  assert.equal(extractTlsServerName(hello), "allowed.example");
  assert.equal(extractTlsServerName(hello.subarray(0, 8)), undefined);
  assert.equal(extractTlsServerName(makeHello("bad..example")), null);
  assert.equal(extractTlsServerName(Buffer.from("invalid")), null);
});
