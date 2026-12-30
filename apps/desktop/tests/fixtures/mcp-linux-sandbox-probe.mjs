import { createInterface } from "node:readline";
import net from "node:net";
import fs from "node:fs";

async function probe() {
  const proxy = new URL(process.env.HTTP_PROXY);
  const status = fs.readFileSync("/proc/self/status", "utf8");
  const capEff = BigInt("0x" + (status.match(/^CapEff:\\s+([0-9a-f]+)/m)?.[1] ?? "0"));
  const direct = await new Promise(resolve => {
    const socket = net.connect({ host: "1.1.1.1", port: 443 });
    socket.setTimeout(750);
    socket.once("connect", () => { socket.destroy(); resolve("connected"); });
    socket.once("error", () => resolve("blocked"));
    socket.once("timeout", () => { socket.destroy(); resolve("blocked"); });
  });
  const proxyResult = await new Promise(resolve => {
    const socket = net.connect(Number(proxy.port), "127.0.0.1");
    let output = "";
    socket.setTimeout(3000);
    socket.once("connect", () => socket.write("CONNECT blocked.example:443 HTTP/1.1\r\nHost: blocked.example\r\n\r\n"));
    socket.on("data", chunk => { output += chunk.toString(); });
    socket.once("end", () => resolve(output.split("\r\n")[0]));
    socket.once("error", () => resolve("proxy-error"));
    socket.once("timeout", () => { socket.destroy(); resolve("proxy-timeout"); });
  });
  return {
    cwd: process.cwd(),
    home: process.env.HOME,
    hostHomeVisible: fs.existsSync(process.env.MCP_TEST_HOST_HOME),
    direct,
    netAdmin: (capEff & (1n << 12n)) !== 0n,
    proxy: proxyResult
  };
}

const input = createInterface({ input: process.stdin });
for await (const line of input) {
  let message;
  try { message = JSON.parse(line); } catch { continue; }
  if (message.method === "notifications/initialized") continue;
  if (!("id" in message)) continue;
  let result;
  if (message.method === "initialize") {
    result = { protocolVersion: message.params?.protocolVersion ?? "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "linux-sandbox-probe", version: "1.0.0" } };
  } else if (message.method === "tools/list") {
    result = { tools: [{ name: "sandbox_probe", description: "Verify the sandbox boundary", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } }] };
  } else if (message.method === "tools/call") {
    result = { content: [{ type: "text", text: JSON.stringify(await probe()) }] };
  } else {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Method not found" } }) + "\n");
    continue;
  }
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }) + "\n");
}
