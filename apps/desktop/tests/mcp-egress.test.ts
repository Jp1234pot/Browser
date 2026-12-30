import test from "node:test";
import assert from "node:assert/strict";
import { createConnection } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { McpEgressBroker, isPublicEgressAddress } from "../src/main/mcp-egress.ts";

test("MCP egress broker denies hosts outside the configured allowlist", { timeout: 5000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), "browser-egress-"));
  const socketPath = join(directory, "proxy.sock");
  const broker = new McpEgressBroker(socketPath, ["allowed.example"]);
  await broker.start();
  const client = createConnection(socketPath);
  try {
    const response = await new Promise<string>((resolve, reject) => {
      let output = "";
      client.on("connect", () => client.write("CONNECT blocked.example:443 HTTP/1.1\r\nHost: blocked.example\r\n\r\n"));
      client.on("data", chunk => { output += chunk.toString(); });
      client.on("end", () => resolve(output));
      client.on("error", reject);
      setTimeout(() => reject(new Error("egress broker response timed out")), 3000);
    });
    assert.match(response, /^HTTP\/1\.1 403/);
    assert.match(response, /Egress host is not allowlisted/);
  } finally {
    client.destroy();
    await broker.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("MCP egress rejects private, reserved, and non-global addresses", () => {
  const blocked = ["0.0.0.1", "10.0.0.1", "127.0.0.1", "169.254.1.1", "172.16.0.1", "192.168.1.1", "100.64.0.1", "198.18.0.1", "203.0.113.10", "224.0.0.1", "255.255.255.255", "::", "::1", "::ffff:127.0.0.1", "fc00::1", "fe80::1", "fec0::1", "ff02::1", "2001:db8::1", "2002::1", "64:ff9b:1::1", "3fff::1"];
  const publicAddresses = ["8.8.8.8", "1.1.1.1", "2001:4860:4860::8888"];
  for (const address of blocked) assert.equal(isPublicEgressAddress(address), false, address);
  for (const address of publicAddresses) assert.equal(isPublicEgressAddress(address), true, address);
});
