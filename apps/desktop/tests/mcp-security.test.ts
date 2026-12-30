import test from "node:test";
import assert from "node:assert/strict";
import { consumeCapability, hashArguments, issueCapability, pendingCapabilityCount, revokeCapabilities, validateToolArguments } from "../src/main/mcp-security.ts";

function binding(runId = "run-1", now = 1000) {
  return {
    runId,
    origin: "https://mcp.example",
    toolNamespace: "server-1:lookup",
    argsHash: hashArguments({ query: "browser" }),
    expiresAt: now + 10000
  };
}

test("capability grants are bound to one invocation context and consumed once", () => {
  const now = 1000;
  const value = binding("run-a", now);
  const token = issueCapability(value, now);
  const expected = { runId: value.runId, origin: value.origin, toolNamespace: value.toolNamespace, argsHash: value.argsHash };
  assert.equal(consumeCapability(token, expected, now + 1), true);
  assert.equal(consumeCapability(token, expected, now + 2), false);
});

test("capability mismatch consumes the grant and fails closed", () => {
  const now = 1000;
  const value = binding("run-a", now);
  const token = issueCapability(value, now);
  assert.equal(consumeCapability(token, { ...value, runId: "run-b" }, now + 1), false);
  assert.equal(consumeCapability(token, value, now + 2), false);
});

test("expired grants cannot be consumed or issued", () => {
  const now = 1000;
  const value = binding("run-a", now);
  const token = issueCapability(value, now);
  const expected = { runId: value.runId, origin: value.origin, toolNamespace: value.toolNamespace, argsHash: value.argsHash };
  assert.equal(consumeCapability(token, expected, now + 11000), false);
  assert.throws(() => issueCapability({ ...value, expiresAt: now }, now), /Invalid or expired/);
});

test("issuing a grant prunes expired entries and run revocation removes remaining grants", () => {
  const now = 1000;
  issueCapability(binding("run-a", now), now);
  assert.equal(pendingCapabilityCount(), 1);
  issueCapability(binding("run-b", now + 20000), now + 20000);
  assert.equal(pendingCapabilityCount(), 1);
  revokeCapabilities("run-b");
  assert.equal(pendingCapabilityCount(), 0);
});

test("capabilities cannot cross origins, tool namespaces, argument hashes or run identities", () => {
  const value = binding("run-owner", 1000);
  const token = issueCapability(value, 1000);
  assert.equal(consumeCapability(token, { ...value, runId: "run-attacker" }, 1001), false);
  for (const field of ["origin", "toolNamespace", "argsHash"] as const) {
    const next = issueCapability(value, 1000);
    assert.equal(consumeCapability(next, { ...value, [field]: field === "argsHash" ? "f".repeat(64) : "https://attacker.example" }, 1001), false);
  }
  revokeCapabilities();
  assert.equal(pendingCapabilityCount(), 0);
});

test("nested MCP object and array schemas validate recursively", () => {
  const schema = {
    type: "object",
    properties: {
      profile: {
        type: "object",
        required: ["name"],
        additionalProperties: false,
        properties: {
          name: { type: "string", minLength: 2, maxLength: 20 },
          tags: { type: "array", minItems: 1, maxItems: 3, uniqueItems: true, items: { type: "string", pattern: "^[a-z]+$" } }
        }
      }
    },
    required: ["profile"],
    additionalProperties: false
  };
  assert.equal(validateToolArguments({ profile: { name: "Veil", tags: ["browser", "agent"] } }, schema), undefined);
  assert.match(validateToolArguments({ profile: { tags: ["browser"] } }, schema) ?? "", /Missing required argument/);
  assert.match(validateToolArguments({ profile: { name: "A", tags: ["browser"] } }, schema) ?? "", /too short/);
  assert.match(validateToolArguments({ profile: { name: "Veil", tags: ["browser", "browser"] } }, schema) ?? "", /duplicate items/);
  assert.match(validateToolArguments({ profile: { name: "Veil", tags: ["Browser"] } }, schema) ?? "", /required format/);
  assert.match(validateToolArguments({ profile: { name: "Veil", extra: true } }, schema) ?? "", /Unknown argument/);
});

test("MCP schema validation rejects prototype keys and inherited required properties", () => {
  const schema = { type: "object", properties: {}, required: ["admin"], additionalProperties: false };
  const inherited = Object.create({ admin: true });
  assert.match(validateToolArguments(inherited, schema) ?? "", /Missing required argument/);
  const polluted = JSON.parse('{"__proto__":{"polluted":true}}');
  assert.match(validateToolArguments(polluted, { type: "object", properties: {}, additionalProperties: false }) ?? "", /Unknown argument/);
  assert.equal(({} as { polluted?: boolean }).polluted, undefined);
});

test("MCP schema validation rejects unsafe regex patterns and unsupported references", () => {
  assert.match(validateToolArguments({ value: "aaaaaaaa" }, {
    type: "object", properties: { value: { type: "string", pattern: "^(a+)+$" } }
  }) ?? "", /unsafe pattern/);
  assert.equal(validateToolArguments({ value: "safe" }, {
    type: "object", properties: { value: { type: "string", pattern: "^[a-z]+$" } }
  }), undefined);
  assert.match(validateToolArguments({ value: "safe" }, {
    type: "object", properties: { value: { type: "string", $ref: "#/$defs/value" } }
  }) ?? "", /unsupported validation keyword/);
  assert.match(validateToolArguments({ value: "x" }, {
    type: "object", properties: { value: { type: "string", pattern: "^[a-z]{1,99999999}$" } }
  }) ?? "", /unsafe pattern/);
  assert.match(validateToolArguments({ value: "aaaaaaaa" }, {
    type: "object", properties: { value: { type: "string", pattern: "^a*a*a*b$" } }
  }) ?? "", /unsafe pattern/);
  assert.match(validateToolArguments({ value: "aaaa" }, {
    type: "object", properties: { value: { type: "string", pattern: "^(a?)+$" } }
  }) ?? "", /unsafe pattern/);
  assert.match(validateToolArguments({ extra: "x" }, {
    type: "object", properties: {}, patternProperties: { ".*": { type: "string" } }
  }) ?? "", /unsupported validation keyword/);
});

test("MCP schema validation bounds recursion and node expansion", () => {
  let nested: Record<string, unknown> = { type: "string" };
  for (let i = 0; i < 20; i++) nested = { type: "object", properties: { next: nested } };
  let value: Record<string, unknown> = {};
  let cursor = value;
  for (let i = 0; i < 20; i++) { cursor.next = {}; cursor = cursor.next as Record<string, unknown>; }
  assert.match(validateToolArguments(value, { type: "object", properties: { next: nested } }) ?? "", /complexity limit/);
});

test("MCP schema composition enforces allOf, anyOf and exactly-one semantics", () => {
  const anyOf = { type: "object", properties: { value: { anyOf: [{ type: "string" }, { type: "integer" }] } } };
  assert.equal(validateToolArguments({ value: "text" }, anyOf), undefined);
  assert.equal(validateToolArguments({ value: 3 }, anyOf), undefined);
  assert.match(validateToolArguments({ value: false }, anyOf) ?? "", /does not match any allowed schema/);
  const oneOf = { type: "object", properties: { value: { oneOf: [{ type: "number" }, { type: "integer" }] } } };
  assert.match(validateToolArguments({ value: 3 }, oneOf) ?? "", /exactly one schema/);
  assert.equal(validateToolArguments({ value: 3.5 }, oneOf), undefined);
  const allOf = { type: "object", properties: { value: { allOf: [{ type: "string" }, { minLength: 3 }] } } };
  assert.match(validateToolArguments({ value: "x" }, allOf) ?? "", /all schema constraints/);
  assert.equal(validateToolArguments({ value: "safe" }, allOf), undefined);
});
