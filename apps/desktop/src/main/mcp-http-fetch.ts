import { lookup } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { checkServerIdentity } from "node:tls";
import { isPublicEgressAddress } from "./mcp-egress.ts";

const MAX_REQUEST_BYTES = 1024 * 1024;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const REQUEST_TIMEOUT = 30000;

function normalizedHost(value: string) {
  return value.replace(/^\[|\]$/g, "").toLowerCase();
}

function isLoopbackAddress(value: string) {
  const host = normalizedHost(value);
  return host === "::1" || isIP(host) === 4 && Number(host.split(".")[0]) === 127 && host === "127.0.0.1";
}

function isLocalEndpoint(hostname: string) {
  return ["localhost", "127.0.0.1", "::1"].includes(normalizedHost(hostname));
}

async function resolvePinnedAddress(url: URL) {
  const hostname = normalizedHost(url.hostname);
  const local = isLocalEndpoint(hostname);
  if (url.protocol !== "https:" && !(local && url.protocol === "http:")) throw new TypeError("Remote MCP endpoints must use HTTPS.");
  const addresses = await lookup(hostname, { all: true, verbatim: true });
  if (!addresses.length) throw new TypeError("MCP endpoint did not resolve to an address.");
  if (local ? addresses.some(item => !isLoopbackAddress(item.address)) : addresses.some(item => !isPublicEgressAddress(item.address))) {
    throw new TypeError("MCP endpoint resolved to a private, loopback, or reserved address.");
  }
  return { address: addresses[0], hostname };
}

function responseHeaders(headers: Record<string, string | string[] | number | undefined>) {
  const result = new Headers();
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    for (const item of Array.isArray(value) ? value : [String(value)]) result.append(name, item);
  }
  return result;
}

function boundedResponseStream(incoming: import("node:http").IncomingMessage) {
  let total = 0;
  let failed = false;
  return new ReadableStream<Uint8Array>({
    start(controller) {
      incoming.on("data", (chunk: Buffer) => {
        if (failed) return;
        total += chunk.byteLength;
        if (total > MAX_RESPONSE_BYTES) {
          failed = true;
          incoming.destroy();
          controller.error(new TypeError("MCP HTTP response exceeds the 1 MB limit."));
          return;
        }
        controller.enqueue(new Uint8Array(chunk));
      });
      incoming.once("end", () => { if (!failed) controller.close(); });
      incoming.once("aborted", () => { if (!failed) { failed = true; controller.error(new TypeError("MCP HTTP response ended before completion.")); } });
      incoming.once("error", error => { if (!failed) { failed = true; controller.error(error); } });
    },
    cancel() { incoming.destroy(); }
  });
}

export function createPinnedMcpFetch(endpoint: URL): typeof fetch {
  const expectedOrigin = endpoint.origin;
  return async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, { ...init, redirect: "manual" });
    const url = new URL(request.url);
    if (url.origin !== expectedOrigin || url.username || url.password || url.hash) throw new TypeError("MCP transport attempted a request outside its configured endpoint origin.");
    const { address, hostname } = await resolvePinnedAddress(url);
    const declaredLength = Number(request.headers.get("content-length") ?? 0);
    if (declaredLength > MAX_REQUEST_BYTES) throw new TypeError("MCP HTTP request exceeds the 1 MB limit.");
    const body = request.body ? Buffer.from(await request.arrayBuffer()) : undefined;
    if (body && body.byteLength > MAX_REQUEST_BYTES) throw new TypeError("MCP HTTP request exceeds the 1 MB limit.");
    const headers: Record<string, string> = {};
    request.headers.forEach((value, key) => { headers[key] = value; });
    headers.host = url.host;
    const port = Number(url.port || (url.protocol === "https:" ? 443 : 80));
    const transport = url.protocol === "https:" ? httpsRequest : httpRequest;
    const options = {
      hostname: address.address,
      family: address.family,
      port,
      method: request.method,
      path: url.pathname + url.search,
      headers,
      signal: request.signal,
      ...(url.protocol === "https:" ? {
        servername: isIP(hostname) ? undefined : hostname,
        rejectUnauthorized: true,
        checkServerIdentity: (_name: string, certificate: Parameters<typeof checkServerIdentity>[1]) => checkServerIdentity(hostname, certificate)
      } : {})
    };
    return await new Promise<Response>((resolve, reject) => {
      const outgoing = transport(options, incoming => {
        if (incoming.statusCode !== undefined && incoming.statusCode >= 300 && incoming.statusCode < 400 && incoming.headers.location) {
          incoming.destroy();
          reject(new TypeError("MCP HTTP redirects are blocked; configure the final endpoint URL directly."));
          return;
        }
        const status = incoming.statusCode ?? 502;
        const declaredResponseLength = Number(incoming.headers["content-length"] ?? 0);
        if (declaredResponseLength > MAX_RESPONSE_BYTES) {
          incoming.destroy();
          reject(new TypeError("MCP HTTP response exceeds the 1 MB limit."));
          return;
        }
        const stream = status === 204 || status === 304 ? null : boundedResponseStream(incoming);
        resolve(new Response(stream, { status, statusText: incoming.statusMessage, headers: responseHeaders(incoming.headers) }));
      });
      outgoing.setTimeout(REQUEST_TIMEOUT, () => outgoing.destroy(new Error("MCP HTTP request timed out.")));
      outgoing.once("error", reject);
      if (body) outgoing.end(body);
      else outgoing.end();
    });
  };
}
