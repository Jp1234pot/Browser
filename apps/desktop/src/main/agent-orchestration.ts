import { createHash } from "node:crypto";
import { appendFile, mkdir, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";

export type AgentPlanStep = {
  id: string;
  tool: string;
  argsHash: string;
  status: "planned" | "running" | "completed" | "denied" | "failed";
  attempts: number;
  updatedAt: number;
};
export type AgentCheckpoint = {
  id: string;
  stepId: string;
  kind: "form-submit" | "checkout-payment" | "file-upload" | "delete";
  tool: string;
  target: string;
  status: "pending" | "approved" | "denied";
  createdAt: number;
};
export type AgentTaskState = {
  version: 1;
  taskId: string;
  sessionId: string;
  runId: string;
  goal: string;
  status: "running" | "interrupted" | "completed" | "failed" | "cancelled" | "turn-limit";
  planSteps: AgentPlanStep[];
  completedStepIds: string[];
  visitedUrls: string[];
  pendingCheckpoints: AgentCheckpoint[];
  lastError: { code: string; message: string; at: number } | null;
  actionFingerprints: string[];
  createdAt: number;
  updatedAt: number;
};

const RETRYABLE_CODES = new Set(["ETIMEDOUT", "ECONNRESET", "ECONNREFUSED", "EAI_AGAIN", "ERR_NETWORK_CHANGED", "ERR_TIMED_OUT", "ERR_CONNECTION_RESET", "ERR_CONNECTION_CLOSED", "BROWSER_STALE_REF", "BROWSER_NAVIGATION_TIMEOUT", "BROWSER_WAIT_TIMEOUT"]);
const PERMANENT_CODES = new Set(["401", "403", "404", "MCP_AUTH_401", "MCP_AUTH_403", "MCP_DOMAIN_BLOCKED", "MCP_APPROVAL_DENIED", "MCP_CAPABILITY_INVALID", "MCP_INVALID_ARGUMENTS", "MCP_SCHEMA_INVALID", "MCP_TOOL_SCHEMA_INVALID"]);
export type AgentFailureClass = "transient" | "permanent" | "unknown";
export function classifyAgentFailure(error: unknown): AgentFailureClass {
  const value = error && typeof error === "object" ? error as { code?: unknown; message?: unknown } : {};
  const code = typeof value.code === "string" ? value.code.toUpperCase() : "";
  const message = String(value.message ?? error ?? "").toLowerCase();
  if (PERMANENT_CODES.has(code) || /\b(401|403|404)\b/.test(message) || /schema (violation|invalid)|capability (denied|invalid)|permission denied|forbidden|unauthorized|authentication failed/.test(message)) return "permanent";
  if (RETRYABLE_CODES.has(code) || /timeout|timed out|stale|detached from dom|temporar(y|ily) unavailable|network (blip|changed|error)|econnreset|eai_again/.test(message)) return "transient";
  return "unknown";
}
export function retryDelayMs(attempt: number) {
  return Math.min(4000, 250 * 2 ** Math.max(0, Math.min(4, attempt - 1)));
}
export function actionFingerprint(input: { tabId: string; origin: string; actionType: string; targetRef: string; formStateHash: string }) {
  return createHash("sha256").update(JSON.stringify(input)).digest("hex");
}
export function irreversibleCheckpoint(tool: string, args: Record<string, unknown>, targetDescription = ""): AgentCheckpoint["kind"] | null {
  const text = ([tool, ...Object.entries(args).filter(([key]) => /selector|target|ref|text|label|name|url|action|operation|filename|file/i.test(key)).map(([, value]) => typeof value === "string" ? value : JSON.stringify(value) ?? "")].join(" ") + " " + targetDescription).toLowerCase();
  if (/checkout|payment|pay now|\bpay\b|purchase|place order|confirm order|submit order/.test(text)) return "checkout-payment";
  if (/upload|attach file|choose file|file input|type=file|file.*input/.test(text)) return "file-upload";
  if (/delete|remove|erase|trash/.test(text) || (tool === "browser_press_key" && /delete/i.test(String(args.key ?? "")))) return "delete";
  if (/submit|send form|send message|post reply|publish/.test(text) || (tool === "browser_press_key" && /^enter$/i.test(String(args.key ?? "")))) return "form-submit";
  return null;
}
export function isSafeToRetry(input: { failure: AgentFailureClass; readOnly: boolean; attempt: number; maxAttempts?: number }) {
  return input.failure === "transient" && input.readOnly && input.attempt < (input.maxAttempts ?? 3);
}

export class AgentTaskStore {
  private readonly directory: string;
  private readonly states = new Map<string, AgentTaskState>();
  private writes = Promise.resolve();
  constructor(userDataPath: string) { this.directory = join(userDataPath, "agent-tasks"); }
  private path(taskId: string) {
    if (!/^[a-f0-9-]{36}$/i.test(taskId)) throw new Error("Invalid task identity.");
    return join(this.directory, taskId + ".jsonl");
  }
  async create(sessionId: string, runId: string, goal = ""): Promise<AgentTaskState> {
    const now = Date.now();
    const state: AgentTaskState = { version: 1, taskId: runId, sessionId, runId, goal: goal.slice(0, 16000), status: "running", planSteps: [], completedStepIds: [], visitedUrls: [], pendingCheckpoints: [], lastError: null, actionFingerprints: [], createdAt: now, updatedAt: now };
    await this.persist(state);
    return structuredClone(state);
  }
  async resume(taskId: string, sessionId: string, runId: string): Promise<AgentTaskState> {
    return this.update(taskId, state => {
      state.sessionId = sessionId;
      state.runId = runId;
      state.status = "running";
    });
  }
  async update(taskId: string, mutate: (state: AgentTaskState) => void): Promise<AgentTaskState> {
    let result!: AgentTaskState;
    const operation = this.writes.then(async () => {
      const current = this.states.get(taskId) ?? await this.load(taskId);
      if (!current) throw new Error("Agent task state was not found.");
      const next = structuredClone(current);
      mutate(next);
      next.planSteps = next.planSteps.slice(-500);
      next.completedStepIds = [...new Set(next.completedStepIds)].slice(-500);
      next.visitedUrls = [...new Set(next.visitedUrls)].slice(-500);
      next.pendingCheckpoints = next.pendingCheckpoints.slice(-100);
      next.actionFingerprints = [...new Set(next.actionFingerprints)].slice(-500);
      next.updatedAt = Date.now();
      await mkdir(this.directory, { recursive: true, mode: 0o700 });
      await appendFile(this.path(taskId), JSON.stringify(next) + "\n", { mode: 0o600 });
      this.states.set(taskId, structuredClone(next));
      result = structuredClone(next);
    });
    this.writes = operation.catch(() => undefined);
    await operation;
    return result;
  }
  async get(taskId: string) {
    const state = this.states.get(taskId) ?? await this.load(taskId);
    return state ? structuredClone(state) : null;
  }
  async recoverInterrupted() {
    const tasks = await this.list(500);
    for (const task of tasks) if (task.status === "running") await this.update(task.taskId, state => {
      state.status = "interrupted";
      state.lastError = { code: "PROCESS_RESTARTED", message: "The previous process stopped before this task reached a terminal state.", at: Date.now() };
    });
  }
  async list(limit = 50) {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const files = (await readdir(this.directory)).filter(file => /^[a-f0-9-]{36}\.jsonl$/i.test(file)).slice(0, 500);
    const states = (await Promise.all(files.map(file => this.load(file.slice(0, -6))))).filter((value): value is AgentTaskState => Boolean(value));
    return states.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, Math.max(1, Math.min(100, limit))).map(state => structuredClone(state));
  }
  private async load(taskId: string): Promise<AgentTaskState | null> {
    const path = this.path(taskId);
    try {
      const raw = await readFile(path, "utf8");
      const lines = raw.split("\n").filter(Boolean);
      for (let index = lines.length - 1; index >= 0; index--) {
        try {
          const value = JSON.parse(lines[index]) as AgentTaskState;
          if (value.version === 1 && value.taskId === taskId && typeof value.runId === "string" && /^[a-f0-9-]{36}$/i.test(value.runId) && typeof value.sessionId === "string" && Array.isArray(value.planSteps) && Array.isArray(value.completedStepIds) && Array.isArray(value.visitedUrls) && Array.isArray(value.pendingCheckpoints) && Array.isArray(value.actionFingerprints)) {
            value.goal = typeof value.goal === "string" ? value.goal.slice(0, 16000) : "";
            this.states.set(taskId, value);
            return value;
          }
        } catch {}
      }
      return null;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }
  private async persist(state: AgentTaskState) {
    const path = this.path(state.taskId);
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const line = JSON.stringify(state) + "\n";
    const operation = this.writes.then(() => appendFile(path, line, { mode: 0o600 }));
    this.writes = operation.catch(() => undefined);
    await operation;
    this.states.set(state.taskId, structuredClone(state));
  }
}
