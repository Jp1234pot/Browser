import test from "node:test";
import assert from "node:assert/strict";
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
  ip: findExecutable("ip", process.env, "linux") ?? ["/usr/sbin/ip", "/sbin/ip"].find(existsSync)
};

test("Linux MCP sandbox masks home, blocks direct egress, and routes proxy requests through the broker", {
  skip: process.platform !== "linux" || !existsSync(proxyPath) || !existsSync(bridgePath) || !linuxTools.bwrap || !linuxTools.prlimit || !linuxTools.ip,
  timeout: 25000
}, async () => {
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
  const child = spawn(launch.command, launch.args, { cwd: launch.cwd, env: launch.env, stdio: ["pipe", "pipe", "pipe"], detached: true });
  let stdout = "";
  let stderr = "";
  child.stdout?.on("data", chunk => { stdout += chunk.toString(); });
  child.stderr?.on("data", chunk => { stderr += chunk.toString(); });
  try {
    const result = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
      const timer = setTimeout(() => {
        try { child.kill("SIGTERM"); } catch {}
        reject(new Error("Linux sandbox launch timed out. " + stderr));
      }, 18000);
      child.once("error", error => { clearTimeout(timer); reject(error); });
      child.once("close", (code, signal) => { clearTimeout(timer); resolve({ code, signal }); });
    });
    assert.equal(result.code, 0, "sandbox exited unsuccessfully: " + stderr);
    const line = stdout.split("\n").find(value => value.startsWith("{"));
    assert.ok(line, "sandbox did not return its verification payload: " + stdout + stderr);
    const payload = JSON.parse(line);
    assert.equal(payload.cwd, "/workspace");
    assert.equal(payload.home, "/tmp/mcp-home");
    assert.equal(payload.hostHomeVisible, false);
    assert.equal(payload.direct, "blocked");
    assert.match(payload.proxy, /^HTTP\/1\.1 403/);
  } finally {
    await client.close().catch(() => undefined);
    await broker.close();
    await rm(socketDir, { recursive: true, force: true });
  }
});
