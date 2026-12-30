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
  return value !== "::1" && value !== "::" && !value.startsWith("::") && !value.startsWith("fc") && !value.startsWith("fd") && !/^fe[89ab]/.test(value) && !value.startsWith("ff") && !/^fec[0-9a-f]:/.test(value) && first !== 0x0100 && !(first === 0x2001 && second <= 0x01ff) && !value.startsWith("2001:db8:") && !value.startsWith("2002:") && !value.startsWith("64:ff9b:") && !(first === 0x3fff && second <= 0x0fff);
}
export function extractTlsServerName(data: Buffer): string | null | undefined {
  if (data.length < 5) return undefined;
  if (data[0] !== 22 || data[1] !== 3) return null;
  const recordLength = data.readUInt16BE(3);
  if (recordLength > 18432) return null;
  if (data.length < 5 + recordLength) return undefined;
  const record = data.subarray(5, 5 + recordLength);
  if (record.length < 4 || record[0] !== 1) return null;
  const helloLength = record.readUIntBE(1, 3);
  if (helloLength + 4 > record.length) return null;
  const end = helloLength + 4;
  let offset = 4;
  if (offset + 34 > end) return null;
  offset += 34;
  if (offset + 1 > end) return null;
  const sessionLength = record[offset++];
  if (offset + sessionLength + 2 > end) return null;
  offset += sessionLength;
  const cipherLength = record.readUInt16BE(offset);
  offset += 2;
  if (offset + cipherLength + 1 > end) return null;
  offset += cipherLength;
  const compressionLength = record[offset++];
  if (offset + compressionLength + 2 > end) return null;
  offset += compressionLength;
  const extensionsLength = record.readUInt16BE(offset);
  offset += 2;
  const extensionsEnd = offset + extensionsLength;
  if (extensionsEnd > end) return null;
  while (offset + 4 <= extensionsEnd) {
    const type = record.readUInt16BE(offset);
    const length = record.readUInt16BE(offset + 2);
    offset += 4;
    if (offset + length > extensionsEnd) return null;
    if (type === 0) {
      const extensionEnd = offset + length;
      if (offset + 2 > extensionEnd) return null;
      const listLength = record.readUInt16BE(offset);
      let cursor = offset + 2;
      const listEnd = cursor + listLength;
      if (listEnd > extensionEnd) return null;
      while (cursor + 3 <= listEnd) {
        const nameType = record[cursor++];
        const nameLength = record.readUInt16BE(cursor);
        cursor += 2;
        if (cursor + nameLength > listEnd) return null;
        if (nameType === 0) {
          const name = record.subarray(cursor, cursor + nameLength);
          if ([...name].some(byte => byte < 0x21 || byte > 0x7e)) return null;
          const host = name.toString("ascii").toLowerCase().replace(/\.$/, "");
          const labels = host.split(".");
          return host.length <= 253 && !isIP(host) && labels.every(label => label.length > 0 && label.length <= 63 && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label)) ? host : null;
        }
        cursor += nameLength;
      }
      return null;
    }
    offset += length;
  }
  return null;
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
      let handshake = Buffer.alloc(0);
      const handshakeTimer = setTimeout(() => { socket.destroy(); remote.destroy(); }, 15000);
      socket.once("close", () => clearTimeout(handshakeTimer));
      const onHandshake = (chunk: Buffer) => {
        handshake = Buffer.concat([handshake, chunk]);
        if (handshake.length > 65536) { clearTimeout(handshakeTimer); socket.destroy(); remote.destroy(); return; }
        const serverName = extractTlsServerName(handshake);
        if (serverName === undefined) return;
        clearTimeout(handshakeTimer);
        socket.off("data", onHandshake);
        if (!serverName || serverName !== target.host.toLowerCase()) { socket.destroy(); remote.destroy(); return; }
        socket.setTimeout(0);
        remote.setTimeout(0);
        remote.write(handshake);
        socket.pipe(remote);
        remote.pipe(socket);
      };
      socket.on("data", onHandshake);
      if (rest.length) onHandshake(rest);
    } else {
      const requestLines = lines.slice(1).filter(Boolean).filter(line => !/^(?:proxy-authorization|proxy-connection|host|connection|keep-alive):/i.test(line));
      const hostHeader = "Host: " + target.host + (target.port === 80 ? "" : ":" + target.port);
      const output = [match[1] + " " + (target.path ?? "/") + " HTTP/1.1", hostHeader, ...requestLines, "Connection: close", "", ""].join("\r\n");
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
