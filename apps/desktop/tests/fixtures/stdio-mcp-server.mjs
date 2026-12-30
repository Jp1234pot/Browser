import { createInterface } from "node:readline";

const input = createInterface({ input: process.stdin });
for await (const line of input) {
  let message;
  try { message = JSON.parse(line); } catch { continue; }
  if (message.method === "notifications/initialized") continue;
  if (!("id" in message)) continue;
  let result;
  if (message.method === "initialize") {
    result = { protocolVersion: message.params?.protocolVersion ?? "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "stdio-fixture", version: "1.0.0" } };
  } else if (message.method === "tools/list") {
    result = { tools: [{ name: "fixture_snapshot", description: "Return a fixture snapshot", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } }] };
  } else if (message.method === "tools/call") {
    result = { content: [{ type: "text", text: "stdio-ready" }] };
  } else {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Method not found" } }) + "\n");
    continue;
  }
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }) + "\n");
}