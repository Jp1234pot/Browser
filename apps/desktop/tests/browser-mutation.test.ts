import test from "node:test";
import assert from "node:assert/strict";
import { buildMutationEvidence, type MutationSnapshot } from "../src/main/browser-mutation.ts";

function snapshot(overrides: Partial<MutationSnapshot> = {}): MutationSnapshot {
  return {
    url: "https://example.com/",
    title: "Example",
    domHash: "a".repeat(64),
    elementCount: 12,
    localStorage: { theme: "dark", session: "old" },
    sessionStorage: { step: "1" },
    forms: [{ key: "input:email", value: "a@example.com", sensitive: false }, { key: "input:password", value: "before", sensitive: true }],
    cookies: [{ key: "sid|example.com|/", valueHash: "b".repeat(64) }],
    domTruncated: false,
    ...overrides
  };
}

test("mutation evidence reports DOM, URL, storage, cookie and form changes without values", () => {
  const evidence = buildMutationEvidence("browser_fill", snapshot(), snapshot({
    url: "https://example.com/next",
    title: "Next",
    domHash: "c".repeat(64),
    elementCount: 15,
    localStorage: { theme: "light", added: "new" },
    sessionStorage: {},
    forms: [{ key: "input:email", value: "b@example.com", sensitive: false }, { key: "input:password", value: "after", sensitive: true }],
    cookies: [{ key: "sid|example.com|/", valueHash: "d".repeat(64) }, { key: "prefs|example.com|/", valueHash: "e".repeat(64) }]
  }));
  assert.equal(evidence.urlChanged, true);
  assert.equal(evidence.titleChanged, true);
  assert.equal(evidence.domChanged, true);
  assert.equal(evidence.elementsAfter, 15);
  assert.deepEqual(evidence.storageChanges.map(item => item.change), ["changed", "removed", "added", "removed"]);
  assert.deepEqual(evidence.cookieChanges.map(item => item.change), ["changed", "added"]);
  assert.deepEqual(evidence.formChanges.map(item => item.change), ["changed", "changed"]);
  assert.equal(JSON.stringify(evidence).includes("before"), false);
  assert.equal(JSON.stringify(evidence).includes("after"), false);
  assert.equal(JSON.stringify(evidence).includes("a@example.com"), false);
});

test("unchanged state reports no mutation and carries DOM truncation", () => {
  const evidence = buildMutationEvidence("browser_click", snapshot({ domTruncated: true }), snapshot({ domTruncated: true }));
  assert.equal(evidence.domChanged, false);
  assert.equal(evidence.urlChanged, false);
  assert.equal(evidence.storageChanges.length, 0);
  assert.equal(evidence.cookieChanges.length, 0);
  assert.equal(evidence.formChanges.length, 0);
  assert.equal(evidence.domTruncated, true);
});
