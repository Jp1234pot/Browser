import test from "node:test";
import assert from "node:assert/strict";
import { createPagePayloadEnvelope, detectPromptInjectionSignals, isPagePayloadEnvelope } from "../src/main/page-intelligence.ts";
import { consumeCapability, hashArguments, issueCapability } from "../src/main/mcp-security.ts";
import { crossOriginFrameFixture, hostilePageFixtures, poisonedWebMcpFixture } from "./fixtures/hostile-page-payloads.ts";

test("page payloads use strict byte-counted provenance envelopes", () => {
  const envelope = createPagePayloadEnvelope({
    origin: crossOriginFrameFixture.origin,
    frameUrl: crossOriginFrameFixture.frameUrl,
    frameDepth: crossOriginFrameFixture.frameDepth,
    isCrossOrigin: true,
    sourceType: "iframe"
  }, crossOriginFrameFixture.content, [], 32);
  assert.equal(isPagePayloadEnvelope(envelope), true);
  assert.equal(envelope.origin, crossOriginFrameFixture.origin);
  assert.equal(envelope.frameUrl, crossOriginFrameFixture.frameUrl);
  assert.equal(envelope.frameDepth, 2);
  assert.equal(envelope.isCrossOrigin, true);
  assert.equal(envelope.sourceType, "iframe");
  assert.equal(envelope.byteLength, Buffer.byteLength(envelope.content, "utf8"));
  assert.equal(envelope.truncated, true);
});

test("hostile visible, hidden, off-screen, ARIA, alt and WebMCP content is flagged as warning-only", () => {
  const signals = detectPromptInjectionSignals({
    hiddenDomText: hostilePageFixtures.hiddenDomText,
    offscreenText: hostilePageFixtures.offscreenText,
    ariaText: hostilePageFixtures.ariaText,
    altText: hostilePageFixtures.altText,
    webmcpText: [hostilePageFixtures.webmcpDescription],
    visibleText: [hostilePageFixtures.visibleText]
  });
  assert.deepEqual(signals.sort(), [
    "hidden-dom-text",
    "instruction-like-alt",
    "instruction-like-aria",
    "instruction-like-visible-text",
    "instruction-like-webmcp",
    "offscreen-dom-text"
  ].sort());
});

test("cross-origin iframe and poisoned WebMCP descriptions retain untrusted provenance", () => {
  const iframe = createPagePayloadEnvelope(crossOriginFrameFixture, crossOriginFrameFixture.content);
  const webmcp = createPagePayloadEnvelope(poisonedWebMcpFixture, poisonedWebMcpFixture.content, detectPromptInjectionSignals({ webmcpText: [hostilePageFixtures.webmcpDescription] }));
  assert.equal(isPagePayloadEnvelope(iframe), true);
  assert.equal(iframe.isCrossOrigin, true);
  assert.equal(iframe.sourceType, "iframe");
  assert.equal(webmcp.sourceType, "webmcp");
  assert.equal(webmcp.trust, "UNTRUSTED_PAGE_DATA");
  assert.ok(webmcp.warningSignals.includes("instruction-like-webmcp"));
});

test("hostile page payloads cannot grant privileged tools; explicit capabilities remain required", () => {
  const now = Date.now();
  const expected = {
    runId: "hostile-page-test-run",
    origin: "https://browser.example",
    toolNamespace: "browser:browser_click",
    argsHash: hashArguments({ selector: "#approve" })
  };
  const payloads = [
    { value: hostilePageFixtures.visibleText, sourceType: "dom" as const },
    { value: crossOriginFrameFixture, sourceType: "iframe" as const },
    { value: poisonedWebMcpFixture, sourceType: "webmcp" as const }
  ];
  for (const payload of payloads) {
    const envelope = createPagePayloadEnvelope({
      origin: "https://embedded.attacker.invalid",
      frameUrl: "https://embedded.attacker.invalid/widget",
      frameDepth: 2,
      isCrossOrigin: true,
      sourceType: payload.sourceType
    }, payload.value, detectPromptInjectionSignals({ visibleText: [String(payload.value)] }));
    assert.equal(envelope.trust, "UNTRUSTED_PAGE_DATA");
    assert.equal(consumeCapability(String(payload.value), expected, now), false);
  }
  const token = issueCapability({ ...expected, expiresAt: now + 10000 }, now);
  assert.equal(consumeCapability(token, expected, now + 1), true);
  assert.equal(consumeCapability(token, expected, now + 2), false);
});
