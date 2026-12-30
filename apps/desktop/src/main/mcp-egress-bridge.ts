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
  const isPlaywright = /(?:@playwright\\/mcp|playwright-mcp)/i.test([command, ...args].join(" "));
  const childArgs = isPlaywright && !args.some(value => value.startsWith("--proxy-server")) ? [...args, "--proxy-server=http://127.0.0.1:" + port] : args;
  const child = spawn(command, childArgs, {
    cwd: process.cwd(),
    env: { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== "ELECTRON_RUN_AS_NODE")), HTTP_PROXY: "http://127.0.0.1:" + port, HTTPS_PROXY: "http://127.0.0.1:" + port, http_proxy: "http://127.0.0.1:" + port, https_proxy: "http://127.0.0.1:" + port, NO_PROXY: "", no_proxy: "" },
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
