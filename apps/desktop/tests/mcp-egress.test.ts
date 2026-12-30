import test from "node:test";
import assert from "node:assert/strict";
import { createConnection } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { McpEgressBroker } from "../src/main/mcp-egress.ts";

test("MCP egress broker denies hosts outside the configured allowlist", { timeout: 5000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), "browser-egress-"));
  const socketPath = join(directory, "proxy.sock");
  const broker = new McpEgressBroker(socketPath, ["allowed.example"]);
  await broker.start();
  const client = createConnection(socketPath);
  try {
    const response = await new Promise<string>((resolve, reject) => {
      let output = "";
      client.on("connect", () => client.write("CONNECT blocked.example:443 HTTP/1.1\\r\\nHost: blocked.example\\r\\n\\r\\n"));
      client.on("data", chunk => { output += chunk.toString(); });
      client.on("end", () => resolve(output));
      client.on("error", reject);
      setTimeout(() => reject(new Error("egress broker response timed out")), 3000);
    });
    assert.match(response, /^HTTP\\/1\\.1 403/);
    assert.match(response, /Egress host is not allowlisted/);
  } finally {
    client.destroy();
    await broker.close();
    await rm(directory, { recursive: true, force: true });
  }
});
