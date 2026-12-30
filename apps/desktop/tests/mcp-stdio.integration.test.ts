import test from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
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