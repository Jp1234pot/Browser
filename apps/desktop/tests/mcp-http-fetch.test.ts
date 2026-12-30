import test from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createPinnedMcpFetch } from "../src/main/mcp-http-fetch.ts";

async function startServer(handler: (request: IncomingMessage, response: ServerResponse) => void) {
  const server = createServer(handler);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Test server did not bind a TCP port.");
  return {
    url: new URL("http://127.0.0.1:" + address.port + "/mcp"),
    close: () => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  };
}

test("pinned MCP fetch preserves the configured Host header and request body", async () => {
  const server = await startServer((request, response) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", chunk => { body += chunk; });
    request.on("end", () => {
      response.writeHead(200, { "content-type": "text/plain" });
      response.end(request.headers.host + "|" + body);
    });
  });
  try {
    const fetcher = createPinnedMcpFetch(server.url);
    const response = await fetcher(server.url, { method: "POST", body: "hello" });
    assert.equal(response.status, 200);
    assert.equal(await response.text(), server.url.host + "|hello");
  } finally {
    await server.close();
  }
});

test("pinned MCP fetch rejects cross-origin requests and remote plaintext HTTP", async () => {
  const endpoint = new URL("http://127.0.0.1:3000/mcp");
  const fetcher = createPinnedMcpFetch(endpoint);
  await assert.rejects(fetcher(new URL("http://127.0.0.1:3001/mcp")), /outside its configured endpoint origin/);
  await assert.rejects(createPinnedMcpFetch(new URL("http://example.com/mcp"))(new URL("http://example.com/mcp")), /must use HTTPS/);
});

test("pinned MCP fetch rejects private DNS destinations", async () => {
  const fetcher = createPinnedMcpFetch(new URL("https://10.0.0.1/mcp"));
  await assert.rejects(fetcher(new URL("https://10.0.0.1/mcp")), /private, loopback, or reserved/);
});

test("pinned MCP fetch refuses redirects instead of forwarding credentials", async () => {
  const server = await startServer((_request, response) => {
    response.writeHead(302, { location: "https://other.example/collect" });
    response.end();
  });
  try {
    const fetcher = createPinnedMcpFetch(server.url);
    await assert.rejects(fetcher(server.url), /redirects are blocked/);
  } finally {
    await server.close();
  }
});

test("pinned MCP fetch enforces the response limit for chunked bodies", async () => {
  const server = await startServer((_request, response) => {
    response.writeHead(200, { "content-type": "application/octet-stream", "transfer-encoding": "chunked" });
    response.end(Buffer.alloc(1024 * 1024 + 128, 120));
  });
  try {
    const response = await createPinnedMcpFetch(server.url)(server.url);
    await assert.rejects(response.arrayBuffer(), /response exceeds the 1 MB limit/);
  } finally {
    await server.close();
  }
});

test("pinned MCP fetch rejects oversized declared response lengths before reading", async () => {
  const server = await startServer((_request, response) => {
    response.writeHead(200, { "content-length": String(1024 * 1024 + 1) });
    response.end("x");
  });
  try {
    await assert.rejects(createPinnedMcpFetch(server.url)(server.url), /response exceeds the 1 MB limit/);
  } finally {
    await server.close();
  }
});

test("pinned MCP fetch rejects oversized request bodies before dispatch", async () => {
  const server = await startServer((_request, response) => response.end("unexpected"));
  try {
    const fetcher = createPinnedMcpFetch(server.url);
    await assert.rejects(fetcher(server.url, { method: "POST", body: new Uint8Array(1024 * 1024 + 1) }), /request exceeds the 1 MB limit/);
  } finally {
    await server.close();
  }
});
