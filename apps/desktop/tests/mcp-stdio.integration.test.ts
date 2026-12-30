import test from "node:test";
import assert from "node:assert/strict";
import { resolve, join } from "node:path";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

test("stdio MCP integration starts, lists tools, calls a tool, and closes", { timeout: 10000 }, async () => {
  const fixture = fileURLToPath(new URL("./fixtures/stdio-mcp-server.mjs", import.meta.url));
  const transport = new StdioClientTransport({ command: process.execPath, args: [resolve(fixture)] });
  const client = new Client({ name: "browser-stdio-test", version: "1.0.0" });
  await client.connect(transport);
  try {
    const listed = await client.listTools();
    assert.equal(listed.tools.some(tool => tool.name === "fixture_snapshot"), true);
    const result = await client.callTool({ name: "fixture_snapshot", arguments: {} });
    assert.equal(result.content?.[0]?.text, "stdio-ready");
  } finally {
    await client.close();
  }
});

test("stdio proxy terminates the full MCP child process group", { timeout: 15000 }, async () => {
  const fixture = fileURLToPath(new URL("./fixtures/stdio-mcp-tree-server.mjs", import.meta.url));
  const proxy = fileURLToPath(new URL("../src/main/mcp-stdio-proxy.ts", import.meta.url));
  const directory = await mkdtemp(join(tmpdir(), "browser-mcp-tree-"));
  const pidFile = join(directory, "grandchild.pid");
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["--experimental-strip-types", proxy, process.execPath, fixture],
    env: { ...process.env, MCP_TREE_PID_FILE: pidFile }
  });
  const client = new Client({ name: "browser-stdio-tree-test", version: "1.0.0" });
  try {
    await client.connect(transport);
    const listed = await client.listTools();
    assert.equal(listed.tools.some(tool => tool.name === "fixture_snapshot"), true);
    let childPid = 0;
    for (let attempt = 0; attempt < 30; attempt++) {
      try { childPid = Number(await readFile(pidFile, "utf8")); break; }
      catch { await new Promise(resolve => setTimeout(resolve, 50)); }
    }
    assert.ok(childPid > 0, "fixture should record its descendant PID");
    await client.close();
    let alive = true;
    for (let attempt = 0; attempt < 30; attempt++) {
      try { process.kill(childPid, 0); }
      catch (error) {
        if (error && typeof error === "object" && "code" in error && error.code === "ESRCH") { alive = false; break; }
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.equal(alive, false, "the MCP server's descendant should not outlive its proxy");
  } finally {
    await client.close().catch(() => undefined);
    await rm(directory, { recursive: true, force: true });
  }
});
