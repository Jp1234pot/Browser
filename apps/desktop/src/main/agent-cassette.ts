import { createHash } from "node:crypto";
import type { AgentEvent } from "@browser/shared";

type CassettePayload =
  | { kind: "event"; event: AgentEvent }
  | { kind: "tool-call"; callId: string; tool: string; serverId?: string; origin: string; argsHash: string; arguments: Record<string, unknown>; schemaHash: string }
  | { kind: "tool-result"; callId: string; resultHash: string; result: unknown }
  | { kind: "tool-error"; callId: string; errorHash: string; error: string }
  | { kind: "llm-response"; turn: number; message: unknown }
  | { kind: "user-input"; message: string };

type CassetteRecord = { sequence: number; previousHash: string; hash: string; payload: CassettePayload };

const MAX_CASSETTE_BYTES = 16 * 1024 * 1024;
const MAX_CASSETTE_RECORDS = 20000;

function validPayload(value: unknown): value is CassettePayload {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const payload = value as Record<string, unknown>;
  if (payload.kind === "event") return !!payload.event && typeof payload.event === "object" && typeof (payload.event as Record<string, unknown>).type === "string";
  if (payload.kind === "tool-call") return typeof payload.callId === "string" && typeof payload.tool === "string" && typeof payload.origin === "string" && typeof payload.argsHash === "string" && /^[a-f0-9]{64}$/.test(payload.argsHash) && !!payload.arguments && typeof payload.arguments === "object" && !Array.isArray(payload.arguments) && typeof payload.schemaHash === "string" && /^[a-f0-9]{64}$/.test(payload.schemaHash) && (payload.serverId === undefined || typeof payload.serverId === "string");
  if (payload.kind === "tool-result") return typeof payload.callId === "string" && typeof payload.resultHash === "string" && /^[a-f0-9]{64}$/.test(payload.resultHash);
  if (payload.kind === "tool-error") return typeof payload.callId === "string" && typeof payload.errorHash === "string" && /^[a-f0-9]{64}$/.test(payload.errorHash) && typeof payload.error === "string";
  if (payload.kind === "llm-response") return Number.isInteger(payload.turn) && !!payload.message && typeof payload.message === "object";
  if (payload.kind === "user-input") return typeof payload.message === "string";
  return false;
}

export class AgentCassette {
  private records: CassetteRecord[] = [];
  private head = "0".repeat(64);
  private bytes = 0;
  truncated = false;
  readonly sessionId: string;
  readonly runId: string;

  constructor(sessionId: string, runId: string) {
    this.sessionId = sessionId;
    this.runId = runId;
  }

  private append(payload: CassettePayload) {
    if (this.records.length >= MAX_CASSETTE_RECORDS) { this.truncated = true; return false; }
    let serialized: string;
    try { serialized = JSON.stringify(payload); }
    catch { this.truncated = true; return false; }
    const size = Buffer.byteLength(serialized, "utf8");
    if (this.bytes + size > MAX_CASSETTE_BYTES) { this.truncated = true; return false; }
    const sequence = this.records.length + 1;
    const previousHash = this.head;
    const hash = createHash("sha256").update(previousHash + "\n" + sequence + "\n" + serialized).digest("hex");
    let cloned: CassettePayload;
    try { cloned = structuredClone(payload); }
    catch { this.truncated = true; return false; }
    this.records.push({ sequence, previousHash, hash, payload: cloned });
    this.head = hash;
    this.bytes += size;
    return true;
  }

  appendEvent(event: AgentEvent) {
    return this.append({ kind: "event", event });
  }

  appendToolCall(input: Omit<Extract<CassettePayload, { kind: "tool-call" }>, "kind">) {
    return this.append({ kind: "tool-call", ...input });
  }

  appendToolResult(input: Omit<Extract<CassettePayload, { kind: "tool-result" }>, "kind">) {
    return this.append({ kind: "tool-result", ...input });
  }

  appendToolError(input: Omit<Extract<CassettePayload, { kind: "tool-error" }>, "kind">) {
    return this.append({ kind: "tool-error", ...input });
  }

  appendLlmResponse(input: Omit<Extract<CassettePayload, { kind: "llm-response" }>, "kind">) {
    return this.append({ kind: "llm-response", ...input });
  }

  appendUserInput(message: string) {
    return this.append({ kind: "user-input", message });
  }

  events() {
    return this.records.filter(record => record.payload.kind === "event").map(record => structuredClone((record.payload as Extract<CassettePayload, { kind: "event" }>).event));
  }

  userInput() {
    const record = this.records.find(item => item.payload.kind === "user-input");
    return record?.payload.kind === "user-input" ? record.payload.message : "";
  }

  serialize() {
    return JSON.stringify({ version: 1, sessionId: this.sessionId, runId: this.runId, records: this.records, head: this.head, truncated: this.truncated });
  }

  verify() {
    let previousHash = "0".repeat(64);
    let bytes = 0;
    for (let index = 0; index < this.records.length; index++) {
      const record = this.records[index];
      if (!record || record.sequence !== index + 1 || typeof record.previousHash !== "string" || typeof record.hash !== "string" || !/^[a-f0-9]{64}$/.test(record.hash) || !validPayload(record.payload)) return false;
      const serialized = JSON.stringify(record.payload);
      if (typeof serialized !== "string") return false;
      const expected = createHash("sha256").update(previousHash + "\n" + record.sequence + "\n" + serialized).digest("hex");
      if (record.previousHash !== previousHash || record.hash !== expected) return false;
      bytes += Buffer.byteLength(serialized, "utf8");
      previousHash = record.hash;
    }
    return previousHash === this.head && bytes <= MAX_CASSETTE_BYTES && this.records.length <= MAX_CASSETTE_RECORDS;
  }

  static parse(value: string) {
    const parsed = JSON.parse(value) as { version?: number; sessionId?: string; runId?: string; records?: CassetteRecord[]; head?: string; truncated?: boolean };
    if (parsed.version !== 1 || typeof parsed.sessionId !== "string" || !parsed.sessionId || parsed.sessionId.length > 128 || typeof parsed.runId !== "string" || !parsed.runId || parsed.runId.length > 128 || !Array.isArray(parsed.records) || typeof parsed.head !== "string" || !/^[a-f0-9]{64}$/.test(parsed.head)) throw new Error("Unsupported or malformed agent cassette.");
    if (parsed.records.length > MAX_CASSETTE_RECORDS) throw new Error("Agent cassette exceeds its record limit.");
    const cassette = new AgentCassette(parsed.sessionId, parsed.runId);
    cassette.records = parsed.records;
    cassette.head = parsed.head;
    cassette.truncated = parsed.truncated === true;
    if (!cassette.verify()) throw new Error("Agent cassette integrity verification failed.");
    return cassette;
  }
}
