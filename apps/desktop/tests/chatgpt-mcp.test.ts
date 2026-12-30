import test from "node:test";
import assert from "node:assert/strict";
import { isAllowedChatGPTHost, isAllowedChatGPTOrigin, isAllowedChatGPTRequest, isLoopbackAddress, resolveChatGPTPort } from "../src/main/chatgpt-mcp-policy.ts";

test("ChatGPT MCP host validation accepts loopback hosts only", () => {
  assert.equal(isAllowedChatGPTHost("127.0.0.1:8765"), true);
  assert.equal(isAllowedChatGPTHost("localhost:8765"), true);
  assert.equal(isAllowedChatGPTHost("[::1]:8765"), true);
  assert.equal(isAllowedChatGPTHost("evil.example:8765"), false);
  assert.equal(isAllowedChatGPTHost("localhost.evil.example"), false);
  assert.equal(isAllowedChatGPTHost("127.0.0.1.evil.example"), false);
  assert.equal(isAllowedChatGPTHost("localhost:99999"), false);
  assert.equal(isAllowedChatGPTHost(""), false);
});

test("ChatGPT MCP origin validation rejects untrusted browser origins", () => {
  assert.equal(isAllowedChatGPTOrigin(undefined), true);
  assert.equal(isAllowedChatGPTOrigin("http://localhost:6274"), true);
  assert.equal(isAllowedChatGPTOrigin("http://127.0.0.1:6274"), true);
  assert.equal(isAllowedChatGPTOrigin("https://chatgpt.com"), true);
  assert.equal(isAllowedChatGPTOrigin("https://chat.openai.com"), true);
  assert.equal(isAllowedChatGPTOrigin("https://evil.example"), false);
  assert.equal(isAllowedChatGPTOrigin("null"), false);
});

test("ChatGPT MCP request validation requires loopback peer, host and origin", () => {
  assert.equal(isAllowedChatGPTRequest({ host: "127.0.0.1:8765", origin: "http://localhost:6274", remoteAddress: "127.0.0.1" }), true);
  assert.equal(isAllowedChatGPTRequest({ host: "127.0.0.1:8765", remoteAddress: "::ffff:127.0.0.1" }), true);
  assert.equal(isAllowedChatGPTRequest({ host: "evil.example", remoteAddress: "127.0.0.1" }), false);
  assert.equal(isAllowedChatGPTRequest({ host: "localhost:8765", origin: "https://evil.example", remoteAddress: "127.0.0.1" }), false);
  assert.equal(isAllowedChatGPTRequest({ host: "localhost:8765", remoteAddress: "192.168.1.2" }), false);
});

test("loopback address matching does not accept private LAN addresses", () => {
  assert.equal(isLoopbackAddress("::1"), true);
  assert.equal(isLoopbackAddress("127.0.0.1"), true);
  assert.equal(isLoopbackAddress("192.168.1.2"), false);
  assert.equal(isLoopbackAddress("10.0.0.2"), false);
});

test("ChatGPT MCP port defaults safely and rejects invalid values", () => {
  assert.equal(resolveChatGPTPort(undefined), 8765);
  assert.equal(resolveChatGPTPort("9876"), 9876);
  assert.throws(() => resolveChatGPTPort("80"));
  assert.throws(() => resolveChatGPTPort("abc"));
  assert.throws(() => resolveChatGPTPort("65536"));
});
