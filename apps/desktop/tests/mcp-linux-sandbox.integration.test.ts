import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { McpEgressBroker } from "../src/main/mcp-egress.ts";
import { buildMcpProcessLaunch, findExecutable } from "../src/main/mcp-process.ts";

const proxyPath = resolve("apps/desktop/dist-electron/main/mcp-stdio-proxy.js");
const bridgePath = resolve("apps/desktop/dist-electron/main/mcp-egress-bridge.js");
const fixturePath = "/workspace/apps/desktop/tests/fixtures/mcp-linux-sandbox-probe.mjs";
const linuxTools = {
  bwrap: findExecutable("bwrap", process.env, "linux"),
  prlimit: findExecutable("prlimit", process.env, "linux"),
  setpriv: findExecutable("setpriv", process.env, "linux"),
  ip: findExecutable("ip", process.env, "linux") ?? ["/usr/sbin/ip", "/sbin/ip"].find(existsSync)
};

test("Linux MCP sandbox masks home, blocks direct egress, and routes proxy requests through the broker", {
  skip: process.platform !== "linux" || !existsSync(proxyPath) || !existsSync(bridgePath) || !linuxTools.bwrap || !linuxTools.prlimit || !linuxTools.setpriv || !linuxTools.ip,
  timeout: 25000
}, async context => {
  const namespaceProbe = spawnSync(linuxTools.bwrap!, ["--unshare-user", "--unshare-pid", "--unshare-net", "--unshare-ipc", "--unshare-uts", "--cap-add", "CAP_NET_ADMIN", "--cap-add", "CAP_SETPCAP", "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--", "/bin/sh", "-c", linuxTools.ip + " link set lo up"], { encoding: "utf8" });
  if (namespaceProbe.status !== 0 && /Creating new namespace failed: Resource temporarily unavailable|RTNETLINK answers: Operation not permitted/.test(namespaceProbe.stderr)) {
    context.skip("CI runner does not permit the unprivileged network namespace capability required to enable loopback");
    return;
  }
  assert.equal(namespaceProbe.status, 0, namespaceProbe.stderr || namespaceProbe.stdout);
  const socketDir = await mkdtemp(join("/var/tmp", "browser-mcp-sandbox-"));
  const socketPath = join(socketDir, "egress.sock");
  const broker = new McpEgressBroker(socketPath, []);
  await broker.start();
  const env = {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: process.env.HOME ?? "/home/unknown",
    MCP_TEST_HOST_HOME: process.env.HOME ?? "/home/unknown"
  };
  const launch = buildMcpProcessLaunch({
    platform: "linux",
    command: process.execPath,
    args: [fixturePath],
    cwd: process.cwd(),
    env,
    proxyPath,
    egressBridgePath: bridgePath,
    runtimePaths: [process.execPath, bridgePath],
    egressSocketPath: socketPath,
    egressSocketDir: socketDir,
    executables: linuxTools
  });
  const transport = new StdioClientTransport({ command: launch.command, args: launch.args, cwd: launch.cwd, env: launch.env });
  const client = new Client({ name: "linux-sandbox-test", version: "1.0.0" });
  try {
    await client.connect(transport);
    const listed = await client.listTools();
    assert.equal(listed.tools.some(tool => tool.name === "sandbox_probe"), true);
    const result = await client.callTool({ name: "sandbox_probe", arguments: {} });
    const payload = JSON.parse(result.content?.[0]?.text ?? "{}");
    assert.equal(payload.cwd, "/workspace");
    assert.equal(payload.home, "/tmp/mcp-home");
    assert.equal(payload.hostHomeVisible, false);
    assert.equal(payload.direct, "blocked");
    assert.equal(payload.netAdmin, false);
    assert.match(payload.proxy, /^HTTP\/1\.1 403/);
  } finally {
    await client.close().catch(() => undefined);
    await broker.close();
    await rm(socketDir, { recursive: true, force: true });
  }
});
