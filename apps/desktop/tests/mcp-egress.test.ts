import test from "node:test";
import assert from "node:assert/strict";
import { createConnection } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { McpEgressBroker, extractTlsServerName, isPublicEgressAddress } from "../src/main/mcp-egress.ts";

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
  const blocked = ["0.0.0.1", "10.0.0.1", "127.0.0.1", "169.254.1.1", "172.16.0.1", "192.168.1.1", "100.64.0.1", "198.18.0.1", "203.0.113.10", "224.0.0.1", "255.255.255.255", "::", "::1", "::ffff:127.0.0.1", "fc00::1", "fe00::1", "fe80::1", "fec0::1", "fed0::1", "feff::1", "ff02::1", "2001:db8::1", "2002::1", "64:ff9b:1::1", "3fff::1", "1fff::1", "4000::1", "5000::1", "8000::1", "a000::1", "c000::1", "e000::1"];
  const publicAddresses = ["8.8.8.8", "1.1.1.1", "2001:4860:4860::8888", "2606:4700:4700::1111"];
  for (const address of blocked) assert.equal(isPublicEgressAddress(address), false, address);
  for (const address of publicAddresses) assert.equal(isPublicEgressAddress(address), true, address);
});

test("MCP egress extracts and validates TLS ClientHello SNI", () => {
  const hostname = Buffer.from("example.com", "ascii");
  const name = Buffer.concat([Buffer.from([0, hostname.length >> 8, hostname.length & 255]), hostname]);
  const list = Buffer.concat([Buffer.from([name.length >> 8, name.length & 255]), name]);
  const extension = Buffer.concat([Buffer.from([0, 0, list.length >> 8, list.length & 255]), list]);
  const body = Buffer.concat([Buffer.from([3, 3]), Buffer.alloc(32), Buffer.from([0, 0, 2, 0x13, 0x01, 1, 0, extension.length >> 8, extension.length & 255]), extension]);
  const hello = Buffer.concat([Buffer.from([1, body.length >> 16, (body.length >> 8) & 255, body.length & 255]), body]);
  const record = Buffer.concat([Buffer.from([22, 3, 1, hello.length >> 8, hello.length & 255]), hello]);
  assert.equal(extractTlsServerName(record), "example.com");
  assert.equal(extractTlsServerName(record.subarray(0, 10)), undefined);
  assert.equal(extractTlsServerName(Buffer.from([23, 3, 3, 0, 0])), null);
  assert.equal(extractTlsServerName(Buffer.from([22, 3, 1, 0xff, 0xff])), null);
});

test("MCP egress rejects an allowlisted hostname that resolves to loopback", { timeout: 5000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), "browser-egress-local-"));
  const socketPath = join(directory, "proxy.sock");
  const broker = new McpEgressBroker(socketPath, ["localhost"]);
  await broker.start();
  const client = createConnection(socketPath);
  try {
    const response = await new Promise<string>((resolve, reject) => {
      let output = "";
      client.on("connect", () => client.write("CONNECT localhost:443 HTTP/1.1\r\nHost: localhost\r\n\r\n"));
      client.on("data", chunk => { output += chunk.toString(); });
      client.on("end", () => resolve(output));
      client.on("error", reject);
      setTimeout(() => reject(new Error("egress broker response timed out")), 3000);
    });
    assert.match(response, /^HTTP\/1\.1 403/);
    assert.match(response, /private or reserved address/);
  } finally {
    client.destroy();
    await broker.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("TLS SNI parser safely rejects malformed and truncated records", () => {
  for (let length = 0; length < 512; length++) {
    const data = Buffer.alloc(length);
    for (let index = 0; index < length; index++) data[index] = (index * 73 + length * 19) & 255;
    assert.doesNotThrow(() => extractTlsServerName(data));
  }
  for (const data of [
    Buffer.from([22, 3, 1, 0, 4, 1, 0, 0, 0]),
    Buffer.from([22, 3, 1, 0, 8, 1, 255, 255, 255, 0, 0, 0, 0]),
    Buffer.from([22, 3, 1, 0, 4, 1, 0, 0, 0])
  ]) assert.equal(extractTlsServerName(data), null);
});
