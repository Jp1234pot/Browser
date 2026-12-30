import { createServer, type Server, type Socket, isIP } from "node:net";
import { lookup } from "node:dns/promises";
import { connect as netConnect } from "node:net";
import { chmod, mkdir, unlink } from "node:fs/promises";
import { dirname } from "node:path";

const PRIVATE_V4 = /^(?:0\.|10\.|127\.|169\.254\.|192\.0\.(?:0|2)\.|192\.88\.99\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|198\.(?:18|19)\.|198\.51\.100\.|203\.0\.113\.|22[4-9]\.|23\d\.|24\d\.|25[0-5]\.)/;
export function isPublicEgressAddress(address: string) {
  if (isIP(address) === 4) {
    const [a, b, c] = address.split(".").map(Number);
    return !PRIVATE_V4.test(address) && !(a === 192 && (b === 31 && c === 196 || b === 52 && c === 193 || b === 175 && c === 48)) && address !== "255.255.255.255";
  }
  if (isIP(address) !== 6) return false;
  const value = address.toLowerCase().split("%")[0];
  if (value.startsWith("::ffff:")) return isPublicEgressAddress(value.slice(7));
  const first = parseInt(value.split(":")[0] || "0", 16);
  const second = parseInt(value.split(":")[1] || "0", 16);
  return value !== "::1" && value !== "::" && !value.startsWith("::") && !value.startsWith("fc") && !value.startsWith("fd") && !/^fe[89ab]/.test(value) && !value.startsWith("ff") && first !== 0x0100 && !(first === 0x2001 && second <= 0x01ff) && !value.startsWith("2001:db8:") && !value.startsWith("2002:") && !value.startsWith("64:ff9b:");
}
function permitted(host: string, allowlist: string[]) {
  return allowlist.some(rule => {
    const value = rule.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/$/, "");
    if (value.startsWith("*.")) return host.endsWith(value.slice(1)) && host !== value.slice(2);
    return host === value || host === value.split(":")[0];
  });
}
async function resolvePublic(host: string, allowlist: string[]) {
  if (!permitted(host, allowlist)) throw new Error("Egress host is not allowlisted");
  const addresses = await lookup(host, { all: true, verbatim: true });
  if (!addresses.length || addresses.some(item => !isPublicEgressAddress(item.address))) throw new Error("Egress DNS resolved to a private or reserved address");
  return addresses[0];
}
function parseAuthority(value: string) {
  const url = new URL("https://" + value);
  if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) throw new Error("Invalid proxy authority");
  return { host: url.hostname.replace(/^\[|\]$/g, ""), port: Number(url.port || 443) };
}
function reject(socket: Socket, status: number, message: string) {
  socket.end("HTTP/1.1 " + status + " " + message + "\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
}
async function handle(socket: Socket, allowlist: string[]) {
  let upstream: Socket | undefined;
  socket.once("close", () => upstream?.destroy());
  socket.on("error", () => socket.destroy());
  socket.setTimeout(15000, () => socket.destroy());
  let buffer = Buffer.alloc(0);
  const onData = (chunk: Buffer) => { buffer = Buffer.concat([buffer, chunk]); };
  try {
    const first = await new Promise<void>((resolve, rejectPromise) => {
      const done = () => {
        if (buffer.length > 32768) { cleanup(); rejectPromise(new Error("Proxy header too large")); }
        else if (buffer.includes("\r\n\r\n")) { cleanup(); resolve(); }
      };
      let onClose = () => {};
      const cleanup = () => { socket.off("data", onData); socket.off("data", done); socket.off("error", rejectPromise); socket.off("close", onClose); };
      onClose = () => { cleanup(); rejectPromise(new Error("Proxy client closed")); };
      socket.on("data", onData); socket.on("data", done); socket.once("error", rejectPromise); socket.once("close", onClose);
      done();
    });
    void first;
    const boundary = buffer.indexOf("\r\n\r\n") + 4;
    const header = buffer.subarray(0, boundary).toString("latin1");
    const rest = buffer.subarray(boundary);
    const lines = header.split("\r\n");
    const match = /^(CONNECT) ([^ ]+) HTTP\/1\.[01]$/i.exec(lines[0]) ?? /^([A-Z]+) (https?:\/\/[^ ]+) HTTP\/1\.[01]$/i.exec(lines[0]);
    if (!match) return reject(socket, 400, "Bad Request");
    const isConnect = match[1].toUpperCase() === "CONNECT";
    const target: { host: string; port: number; path?: string } = isConnect ? parseAuthority(match[2]) : (() => {
      const url = new URL(match[2]);
      if (url.protocol !== "http:" || url.username || url.password) throw new Error("Only absolute HTTP proxy requests are accepted");
      return { host: url.hostname, port: Number(url.port || 80), path: url.pathname + url.search };
    })();
    if (target.port !== 80 && target.port !== 443) throw new Error("Egress is restricted to TCP ports 80 and 443");
    const resolved = await resolvePublic(target.host, allowlist);
    if (socket.destroyed) return;
    const remote = netConnect({ host: resolved.address, port: target.port });
    upstream = remote;
    remote.on("error", () => socket.destroy());
    await new Promise<void>((resolve, rejectPromise) => { remote.once("connect", resolve); remote.once("error", rejectPromise); });
    if (socket.destroyed) { remote.destroy(); return; }
    socket.setTimeout(0);
    remote.setTimeout(0);
    if (isConnect) {
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (rest.length) remote.write(rest);
      socket.pipe(remote); remote.pipe(socket);
    } else {
      const requestLines = lines.slice(1).filter(Boolean).filter(line => !/^(?:proxy-authorization|proxy-connection|host):/i.test(line));
      const hostHeader = "Host: " + target.host + (target.port === 80 ? "" : ":" + target.port);
      const output = [match[1] + " " + (target.path ?? "/") + " HTTP/1.1", hostHeader, ...requestLines, "", ""].join("\r\n");
      remote.write(output);
      if (rest.length) remote.write(rest);
      socket.pipe(remote); remote.pipe(socket);
    }
    remote.once("close", () => socket.destroy());
  } catch (error) {
    if (!socket.destroyed) reject(socket, 403, error instanceof Error ? error.message : "Forbidden");
  }
}
export class McpEgressBroker {
  private server?: Server;
  private sockets = new Set<Socket>();
  readonly socketPath: string;
  private readonly allowlist: string[];
  constructor(socketPath: string, allowlist: string[]) { this.socketPath = socketPath; this.allowlist = allowlist; }
  async start() {
    await mkdir(dirname(this.socketPath), { recursive: true });
    await unlink(this.socketPath).catch(() => undefined);
    this.server = createServer(socket => {
      if (this.sockets.size >= 128) { socket.destroy(); return; }
      this.sockets.add(socket);
      socket.once("close", () => this.sockets.delete(socket));
      void handle(socket, this.allowlist);
    });
    await new Promise<void>((resolve, rejectPromise) => {
      this.server!.once("error", rejectPromise);
      this.server!.listen(this.socketPath, () => { this.server!.off("error", rejectPromise); void chmod(this.socketPath, 0o600).then(resolve, rejectPromise); });
    });
    return this.socketPath;
  }
  async close() {
    const server = this.server;
    this.server = undefined;
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
    if (server) await new Promise<void>(resolve => server.close(() => resolve()));
    await unlink(this.socketPath).catch(() => undefined);
  }
}
