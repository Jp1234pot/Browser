import { spawn } from "node:child_process";
import { createServer, createConnection } from "node:net";

const socketPath = process.argv[2];
const command = process.argv[3];
const args = process.argv.slice(4);
if (!socketPath || !command) process.exit(64);

const server = createServer(client => {
  const upstream = createConnection(socketPath);
  client.pipe(upstream);
  upstream.pipe(client);
  client.once("error", () => upstream.destroy());
  upstream.once("error", () => client.destroy());
  client.once("close", () => upstream.destroy());
  upstream.once("close", () => client.destroy());
});
server.listen(0, "127.0.0.1", () => {
  const address = server.address();
  if (!address || typeof address === "string") process.exit(70);
  const port = address.port;
  const isPlaywright = /(?:@playwright.*mcp|playwright-mcp)/i.test([command, ...args].join(" "));
  const proxyUrl = "http://127.0.0.1:" + port;
  const childArgs = isPlaywright ? (() => {
    const filtered: string[] = [];
    for (let i = 0; i < args.length; i++) {
      if (args[i] === "--proxy-server" || args[i] === "--proxy-bypass") { i++; continue; }
      if (args[i].startsWith("--proxy-server=") || args[i].startsWith("--proxy-bypass=")) continue;
      filtered.push(args[i]);
    }
    return [...filtered, "--proxy-server=" + proxyUrl, "--proxy-bypass="];
  })() : args;
  const child = spawn(command, childArgs, {
    cwd: process.cwd(),
    env: { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== "ELECTRON_RUN_AS_NODE")), HTTP_PROXY: proxyUrl, HTTPS_PROXY: proxyUrl, http_proxy: proxyUrl, https_proxy: proxyUrl, PLAYWRIGHT_MCP_PROXY_SERVER: proxyUrl, PLAYWRIGHT_MCP_PROXY_BYPASS: "", NO_PROXY: "", no_proxy: "" },
    stdio: ["pipe", "pipe", "pipe"],
    detached: true
  });
  child.stdout?.pipe(process.stdout);
  child.stderr?.pipe(process.stderr);
  process.stdin.pipe(child.stdin!);
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    try { if (child.pid) process.kill(-child.pid, "SIGTERM"); } catch {}
    setTimeout(() => { try { if (child.pid) process.kill(-child.pid, "SIGKILL"); } catch {} }, 750);
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  process.stdin.once("end", stop);
  child.once("exit", (code, signal) => {
    stopping = true;
    server.close();
    if (signal) process.exitCode = signal === "SIGTERM" ? 143 : 128;
    else process.exitCode = code ?? 1;
    process.stdin.destroy();
  });
  child.once("error", error => {
    process.stderr.write(String(error) + "\n");
    process.exitCode = 127;
    process.stdin.destroy();
  });
});
