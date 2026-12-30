import test from "node:test";
import assert from "node:assert/strict";
import { getFrameProvenance } from "../src/main/browser-tools.ts";

test("frame provenance records same-origin and cross-origin relationships", () => {
  assert.deepEqual(getFrameProvenance("https://example.com/frame", "https://example.com/page", 1), {
    origin: "https://example.com", frameDepth: 1, isCrossOrigin: false
  });
  assert.deepEqual(getFrameProvenance("https://other.example/frame", "https://example.com/page", 2), {
    origin: "https://other.example", frameDepth: 2, isCrossOrigin: true
  });
});

test("opaque and non-web frames do not receive a guessed origin", () => {
  assert.deepEqual(getFrameProvenance("about:blank", "https://example.com/page", 1), {
    origin: "opaque", frameDepth: 1, isCrossOrigin: null
  });
  assert.deepEqual(getFrameProvenance("file:///tmp/frame.html", "https://example.com/page", 1), {
    origin: "opaque", frameDepth: 1, isCrossOrigin: null
  });
});
