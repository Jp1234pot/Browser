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

export class AgentCassette {
  private records: CassetteRecord[] = [];
  private head = "0".repeat(64);
  private bytes = 0;
  truncated = false;

  constructor(readonly sessionId: string, readonly runId: string) {}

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
    return this.records.find(record => record.payload.kind === "user-input")?.payload.kind === "user-input"
      ? (this.records.find(record => record.payload.kind === "user-input")!.payload as Extract<CassettePayload, { kind: "user-input" }>).message
      : "";
  }

  serialize() {
    return JSON.stringify({ version: 1, sessionId: this.sessionId, runId: this.runId, records: this.records, head: this.head, truncated: this.truncated });
  }

  verify() {
    let previousHash = "0".repeat(64);
    let bytes = 0;
    for (let index = 0; index < this.records.length; index++) {
      const record = this.records[index];
      if (!record || record.sequence !== index + 1 || !record.payload || typeof record.payload !== "object") return false;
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
    if (parsed.version !== 1 || typeof parsed.sessionId !== "string" || typeof parsed.runId !== "string" || !Array.isArray(parsed.records) || typeof parsed.head !== "string") throw new Error("Unsupported or malformed agent cassette.");
    if (parsed.records.length > MAX_CASSETTE_RECORDS) throw new Error("Agent cassette exceeds its record limit.");
    const cassette = new AgentCassette(parsed.sessionId, parsed.runId);
    cassette.records = parsed.records;
    cassette.head = parsed.head;
    cassette.truncated = parsed.truncated === true;
    if (!cassette.verify()) throw new Error("Agent cassette integrity verification failed.");
    return cassette;
  }
}
