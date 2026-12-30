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

const MAX_SCHEMA_DEPTH = 12;
const MAX_SCHEMA_NODES = 1000;

function jsonEqual(left: unknown, right: unknown) {
  try { return JSON.stringify(left) === JSON.stringify(right); }
  catch { return false; }
}

function safeSchemaPattern(pattern: string) {
  if (pattern.length > 256 || /\\[1-9]|\\k<|\(\?/.test(pattern) || pattern.includes("(") && /[+*?{]/.test(pattern)) return false;
  if (/\([^()]*[+*{][^()]*\)[+*{]/.test(pattern) || /\([^()]*\|[^()]*\)[+*{]/.test(pattern)) return false;
  const structural = pattern.replace(/\[(?:\\.|[^\]])*\]/g, "").replace(/\\./g, "");
  const unbounded = structural.match(/[+*]|\{\d+,\}/g) ?? [];
  if (unbounded.length > 1 || unbounded.length && structural.includes("|")) return false;
  for (const match of pattern.matchAll(/\{(\d+)(?:,(\d*))?\}/g)) {
    const minimum = Number(match[1]);
    const maximum = match[2] === undefined ? minimum : match[2] === "" ? Infinity : Number(match[2]);
    if (minimum > 10000 || maximum > 10000) return false;
  }
  return true;
}

function validateValue(value: unknown, schema: Record<string, unknown>, path: string, depth: number, budget: { nodes: number }): string | undefined {
  if (depth > MAX_SCHEMA_DEPTH || ++budget.nodes > MAX_SCHEMA_NODES) return "Tool schema exceeds the validation complexity limit.";
  if (["$ref", "not", "if", "then", "else", "dependentSchemas", "dependentRequired", "dependencies", "patternProperties", "propertyNames", "contains", "minContains", "maxContains", "prefixItems", "additionalItems", "unevaluatedProperties", "unevaluatedItems"].some(key => Object.hasOwn(schema, key))) return "Tool schema uses an unsupported validation keyword.";
  for (const keyword of ["allOf", "anyOf", "oneOf"] as const) {
    const branches = schema[keyword];
    if (branches === undefined) continue;
    if (!Array.isArray(branches) || !branches.length || branches.length > 32) return "Tool schema contains an invalid " + keyword + " definition.";
    const outcomes = branches.map(branch => branch && typeof branch === "object" && !Array.isArray(branch)
      ? validateValue(value, branch as Record<string, unknown>, path, depth + 1, budget) === undefined
      : false);
    if (keyword === "allOf" && outcomes.some(result => !result)) return path + " does not satisfy all schema constraints.";
    if (keyword === "anyOf" && !outcomes.some(Boolean)) return path + " does not match any allowed schema.";
    if (keyword === "oneOf" && outcomes.filter(Boolean).length !== 1) return path + " must match exactly one schema.";
  }
  const type = schema.type;
  if (type !== undefined) {
    const types = Array.isArray(type) ? type : [type];
    if (!types.length || types.some(item => typeof item !== "string")) return "Tool schema contains an invalid type.";
    const matches = types.some(item =>
      item === "null" ? value === null :
      item === "object" ? Boolean(value && typeof value === "object" && !Array.isArray(value)) :
      item === "array" ? Array.isArray(value) :
      item === "string" ? typeof value === "string" :
      item === "number" ? typeof value === "number" && Number.isFinite(value) :
      item === "integer" ? typeof value === "number" && Number.isSafeInteger(value) :
      item === "boolean" ? typeof value === "boolean" : false);
    if (!matches) return "Argument has the wrong type: " + path;
  }
  if (Array.isArray(schema.enum) && !schema.enum.some(item => jsonEqual(item, value))) return "Argument is not an allowed value: " + path;
  if (Object.hasOwn(schema, "const") && !jsonEqual(schema.const, value)) return "Argument does not match its required value: " + path;
  if (typeof value === "string") {
    if (typeof schema.minLength === "number" && value.length < schema.minLength) return "Argument is too short: " + path;
    if (typeof schema.maxLength === "number" && value.length > schema.maxLength) return "Argument is too long: " + path;
    if (schema.pattern !== undefined) {
      if (typeof schema.pattern !== "string" || !safeSchemaPattern(schema.pattern)) return "Tool schema contains an unsafe pattern.";
      try { if (!new RegExp(schema.pattern).test(value)) return "Argument does not match its required format: " + path; }
      catch { return "Tool schema contains an invalid pattern."; }
    }
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return "Argument must be a finite number: " + path;
    if (typeof schema.minimum === "number" && value < schema.minimum) return "Argument is below its minimum: " + path;
    if (typeof schema.maximum === "number" && value > schema.maximum) return "Argument exceeds its maximum: " + path;
    if (typeof schema.exclusiveMinimum === "number" && value <= schema.exclusiveMinimum) return "Argument must exceed its exclusive minimum: " + path;
    if (typeof schema.exclusiveMaximum === "number" && value >= schema.exclusiveMaximum) return "Argument must be below its exclusive maximum: " + path;
    if (typeof schema.multipleOf === "number" && schema.multipleOf > 0 && Math.abs(value / schema.multipleOf - Math.round(value / schema.multipleOf)) > 1e-10) return "Argument is not a valid multiple: " + path;
  }
  if (Array.isArray(value)) {
    if (typeof schema.minItems === "number" && value.length < schema.minItems) return "Argument has too few items: " + path;
    if (typeof schema.maxItems === "number" && value.length > schema.maxItems) return "Argument has too many items: " + path;
    if (schema.uniqueItems === true) {
      const seen = new Set<string>();
      for (const item of value) {
        const serialized = JSON.stringify(item) ?? String(item);
        if (seen.has(serialized)) return "Argument contains duplicate items: " + path;
        seen.add(serialized);
      }
    }
    if (schema.items !== undefined) {
      if (!schema.items || typeof schema.items !== "object" || Array.isArray(schema.items)) return "Tool schema contains an invalid array item definition.";
      for (let index = 0; index < value.length; index++) {
        const error = validateValue(value[index], schema.items as Record<string, unknown>, path + "[" + index + "]", depth + 1, budget);
        if (error) return error;
      }
    }
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const properties = schema.properties === undefined ? {} : schema.properties;
    if (!properties || typeof properties !== "object" || Array.isArray(properties)) return "Tool schema contains an invalid properties definition.";
    const entries = Object.entries(value as Record<string, unknown>);
    const definitions = properties as Record<string, unknown>;
    if (typeof schema.minProperties === "number" && entries.length < schema.minProperties) return "Argument has too few properties: " + path;
    if (typeof schema.maxProperties === "number" && entries.length > schema.maxProperties) return "Argument has too many properties: " + path;
    const required = schema.required === undefined ? [] : schema.required;
    if (!Array.isArray(required) || required.some(key => typeof key !== "string")) return "Tool schema contains an invalid required list.";
    for (const key of required as string[]) if (!Object.hasOwn(value, key)) return "Missing required argument: " + (path ? path + "." : "") + key;
    for (const [key, item] of entries) {
      if (Object.hasOwn(definitions, key)) {
        const rule = definitions[key];
        if (!rule || typeof rule !== "object" || Array.isArray(rule)) return "Tool schema contains an invalid property definition: " + key;
        const error = validateValue(item, rule as Record<string, unknown>, path ? path + "." + key : key, depth + 1, budget);
        if (error) return error;
      } else if (schema.additionalProperties === false) return "Unknown argument: " + key;
      else if (schema.additionalProperties && typeof schema.additionalProperties === "object" && !Array.isArray(schema.additionalProperties)) {
        const error = validateValue(item, schema.additionalProperties as Record<string, unknown>, path ? path + "." + key : key, depth + 1, budget);
        if (error) return error;
      }
    }
  }
  return undefined;
}

export function validateToolArguments(args: unknown, schema: Record<string, unknown> | undefined): string | undefined {
  if (!args || typeof args !== "object" || Array.isArray(args)) return "Arguments must be a JSON object.";
  if (!schema || schema.type !== "object" || !schema.properties || typeof schema.properties !== "object" || Array.isArray(schema.properties)) return "The tool has no valid object input schema.";
  return validateValue(args, schema, "Arguments", 0, { nodes: 0 });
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
