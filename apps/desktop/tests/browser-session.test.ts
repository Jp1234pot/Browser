import test from "node:test";
import assert from "node:assert/strict";
import { browserSessionPartition } from "../src/main/browser-session.ts";

test("agent sessions are in-memory and separate from persistent user tabs", () => {
  assert.equal(browserSessionPartition("tab-a"), "persist:browser-tab-tab-a");
  assert.equal(browserSessionPartition("run-a", true), "agent-run-a");
  assert.equal(browserSessionPartition("run-a", true).startsWith("persist:"), false);
});

test("session partition ids are validated", () => {
  assert.throws(() => browserSessionPartition(""), /Invalid browser tab id/);
  assert.throws(() => browserSessionPartition("x".repeat(129)), /Invalid browser tab id/);
});
