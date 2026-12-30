import { createHash, randomBytes } from "node:crypto";

export type CapabilityBinding = {
  runId: string;
  origin: string;
  toolNamespace: string;
  argsHash: string;
  expiresAt: number;
};

const capabilities = new Map<string, CapabilityBinding>();
const MAX_CAPABILITIES = 4096;

export function hashArguments(args: Record<string, unknown>) {
  return createHash("sha256").update(JSON.stringify(args)).digest("hex");
}

export function validateToolArguments(args: unknown, schema: Record<string, unknown> | undefined): string | undefined {
  if (!args || typeof args !== "object" || Array.isArray(args)) return "Arguments must be a JSON object.";
  if (!schema || schema.type !== "object" || !schema.properties || typeof schema.properties !== "object" || Array.isArray(schema.properties)) return "The tool has no valid object input schema.";
  const properties = schema.properties as Record<string, unknown>;
  const required = Array.isArray(schema.required) ? schema.required : [];
  for (const key of required) if (typeof key !== "string" || !Object.hasOwn(args, key)) return "Missing required argument: " + String(key);
  if (schema.additionalProperties === false) {
    for (const key of Object.keys(args)) if (!Object.hasOwn(properties, key)) return "Unknown argument: " + key;
  }
  for (const [key, value] of Object.entries(args)) {
    const rule = properties[key];
    if (!rule || typeof rule !== "object" || Array.isArray(rule)) continue;
    const definition = rule as Record<string, unknown>;
    const type = definition.type;
    const valid = type === "string" ? typeof value === "string" :
      type === "number" ? typeof value === "number" && Number.isFinite(value) :
      type === "integer" ? typeof value === "number" && Number.isInteger(value) :
      type === "boolean" ? typeof value === "boolean" :
      type === "array" ? Array.isArray(value) :
      type === "object" ? Boolean(value && typeof value === "object" && !Array.isArray(value)) :
      type === undefined ? true : false;
    if (!valid) return "Argument has the wrong type: " + key;
    if (typeof value === "string") {
      if (typeof definition.minLength === "number" && value.length < definition.minLength) return "Argument is too short: " + key;
      if (typeof definition.maxLength === "number" && value.length > definition.maxLength) return "Argument is too long: " + key;
      if (typeof definition.pattern === "string") {
        try { if (!new RegExp(definition.pattern).test(value)) return "Argument does not match its required format: " + key; }
        catch { return "Tool schema contains an invalid pattern."; }
      }
    }
    if (typeof value === "number") {
      if (typeof definition.minimum === "number" && value < definition.minimum) return "Argument is below its minimum: " + key;
      if (typeof definition.maximum === "number" && value > definition.maximum) return "Argument exceeds its maximum: " + key;
    }
    if (Array.isArray(value)) {
      if (typeof definition.minItems === "number" && value.length < definition.minItems) return "Argument has too few items: " + key;
      if (typeof definition.maxItems === "number" && value.length > definition.maxItems) return "Argument has too many items: " + key;
    }
    if (Array.isArray(definition.enum) && !definition.enum.some(item => Object.is(item, value))) return "Argument is not an allowed value: " + key;
    if ("const" in definition && !Object.is(definition.const, value)) return "Argument does not match its required value: " + key;
  }
  return undefined;
}

export function issueCapability(binding: CapabilityBinding, now = Date.now()) {
  for (const [token, current] of capabilities) if (current.expiresAt <= now) capabilities.delete(token);
  if (!binding.runId || !binding.origin || !binding.toolNamespace || !/^[a-f0-9]{64}$/.test(binding.argsHash) || !Number.isFinite(binding.expiresAt) || binding.expiresAt <= now) throw new Error("Invalid or expired capability binding.");
  if (capabilities.size >= MAX_CAPABILITIES) throw new Error("Capability capacity reached; refusing to issue another grant.");
  const token = randomBytes(32).toString("hex");
  capabilities.set(token, { ...binding, expiresAt: Math.min(binding.expiresAt, now + 30000) });
  return token;
}

export function consumeCapability(token: string, expected: Omit<CapabilityBinding, "expiresAt">, now = Date.now()) {
  const binding = capabilities.get(token);
  capabilities.delete(token);
  return Boolean(binding && binding.expiresAt > now &&
    binding.runId === expected.runId &&
    binding.origin === expected.origin &&
    binding.toolNamespace === expected.toolNamespace &&
    binding.argsHash === expected.argsHash);
}

export function revokeCapabilities(runId?: string) {
  for (const [token, binding] of capabilities) if (!runId || binding.runId === runId) capabilities.delete(token);
}

export function pendingCapabilityCount() {
  return capabilities.size;
}

export type ProvenanceEnvelope = {
  trust: "UNTRUSTED_EXTERNAL_TOOL_DATA";
  origin: string;
  source: string;
  frameDepth: number | null;
  isCrossOrigin: boolean | null;
  content: string;
};

export function quarantineToolData(input: Omit<ProvenanceEnvelope, "trust" | "content">, value: unknown, maxBytes = 24000): string {
  let content: string;
  try { content = typeof value === "string" ? value : JSON.stringify(value) ?? String(value); }
  catch { content = "[unserializable external data]"; }
  const marker = "\n[quarantined output truncated]";
  if (Buffer.byteLength(content, "utf8") > maxBytes) content = Buffer.from(content, "utf8").subarray(0, maxBytes).toString("utf8") + marker;
  const envelope: ProvenanceEnvelope = { trust: "UNTRUSTED_EXTERNAL_TOOL_DATA", ...input, content };
  let serialized = JSON.stringify(envelope);
  while (Buffer.byteLength(serialized, "utf8") > maxBytes) {
    const raw = envelope.content.endsWith(marker) ? envelope.content.slice(0, -marker.length) : envelope.content;
    if (!raw.length) break;
    const excess = Buffer.byteLength(serialized, "utf8") - maxBytes;
    envelope.content = raw.slice(0, Math.max(0, raw.length - Math.max(1, excess))) + marker;
    serialized = JSON.stringify(envelope);
  }
  return serialized;
}

export class RunCircuitBreaker {
  private signatures = new Map<string, number>();
  private schemaErrors = 0;
  private authErrors = 0;
  private stopped = false;

  private readonly limits: { repeatedCalls: number; schemaErrors: number; authErrors: number };

  constructor(limits = { repeatedCalls: 4, schemaErrors: 3, authErrors: 3 }) { this.limits = limits; }

  observe(signature: string, errorCode?: string) {
    if (this.stopped) return true;
    this.signatures.set(signature, (this.signatures.get(signature) ?? 0) + 1);
    if (errorCode === "MCP_INVALID_ARGUMENTS" && ++this.schemaErrors >= this.limits.schemaErrors) this.stopped = true;
    if ((errorCode === "MCP_AUTH_401" || errorCode === "MCP_AUTH_403") && ++this.authErrors >= this.limits.authErrors) this.stopped = true;
    if ((this.signatures.get(signature) ?? 0) >= this.limits.repeatedCalls) this.stopped = true;
    return this.stopped;
  }

  isStopped() { return this.stopped; }
}

export class HashChainTrace {
  private head = "0".repeat(64);
  private records: Array<{ sequence: number; previousHash: string; hash: string; event: unknown }> = [];

  append(event: unknown) {
    const sequence = this.records.length + 1;
    const previousHash = this.head;
    const hash = createHash("sha256").update(previousHash + "\n" + sequence + "\n" + JSON.stringify(event)).digest("hex");
    this.records.push({ sequence, previousHash, hash, event: structuredClone(event) });
    this.head = hash;
    return hash;
  }

  snapshot() { return structuredClone(this.records); }

  verify() {
    let previousHash = "0".repeat(64);
    for (const record of this.records) {
      const expected = createHash("sha256").update(previousHash + "\n" + record.sequence + "\n" + JSON.stringify(record.event)).digest("hex");
      if (record.previousHash !== previousHash || record.hash !== expected) return false;
      previousHash = record.hash;
    }
    return previousHash === this.head;
  }
}
