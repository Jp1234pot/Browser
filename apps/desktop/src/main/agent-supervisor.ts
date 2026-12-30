export type AgentRunLimits = {
  deadlineMs: number;
  maxActiveRuns: number;
  maxToolCalls: number;
  maxToolOutputChars: number;
  maxAssistantChars: number;
};

export type AgentRunSnapshot = {
  sessionId: string;
  runId: string;
  startedAt: number;
  deadlineAt: number;
  toolCalls: number;
  toolOutputChars: number;
  assistantChars: number;
  aborted: boolean;
};

export type AgentRunLease = {
  readonly sessionId: string;
  readonly runId: string;
  readonly signal: AbortSignal;
  readonly controller: AbortController;
  readonly startedAt: number;
  readonly deadlineAt: number;
  check(): void;
  recordToolCall(): number;
  recordToolOutput(chars: number): number;
  recordAssistantOutput(chars: number): number;
  snapshot(): AgentRunSnapshot;
  abort(reason?: string): void;
  pauseDeadline(): void;
  resumeDeadline(): void;
  finish(): void;
};

const DEFAULT_LIMITS: AgentRunLimits = {
  deadlineMs: 300000,
  maxActiveRuns: 24,
  maxToolCalls: 24,
  maxToolOutputChars: 64000,
  maxAssistantChars: 32000
};

export class AgentRunSupervisor {
  private readonly limits: AgentRunLimits;
  private readonly active = new Map<string, AgentRunLease>();

  constructor(limits: Partial<AgentRunLimits> = {}) {
    this.limits = { ...DEFAULT_LIMITS, ...limits };
    for (const [key, value] of Object.entries(this.limits)) {
      if (!Number.isFinite(value) || value <= 0) throw new Error("Invalid agent run limit: " + key);
    }
  }

  start(sessionId: string, runId: string): AgentRunLease {
    if (!sessionId || sessionId.length > 128 || !runId || runId.length > 128) throw new Error("Invalid agent run identity.");
    if (this.active.has(sessionId)) throw new Error("An agent run is already active for this conversation.");
    if (this.active.size >= this.limits.maxActiveRuns) throw new Error("The active agent run limit has been reached.");
    const controller = new AbortController();
    const startedAt = Date.now();
    let deadlineAt = startedAt + this.limits.deadlineMs;
    let pausedAt: number | null = null;
    let toolCalls = 0;
    let toolOutputChars = 0;
    let assistantChars = 0;
    let finished = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const armDeadline = () => {
      if (timer) clearTimeout(timer);
      if (pausedAt !== null || finished) return;
      timer = setTimeout(() => controller.abort("Agent run exceeded its active-time budget."), Math.max(0, deadlineAt - Date.now()));
      timer.unref?.();
    };
    const check = () => {
      if (controller.signal.aborted) throw new Error(String(controller.signal.reason || "Agent run cancelled."));
      if (pausedAt === null && Date.now() >= deadlineAt) {
        controller.abort("Agent run exceeded its active-time budget.");
        throw new Error(String(controller.signal.reason));
      }
    };
    armDeadline();
    const lease: AgentRunLease = {
      sessionId,
      runId,
      signal: controller.signal,
      controller,
      startedAt,
      get deadlineAt() { return deadlineAt; },
      check,
      recordToolCall: () => {
        check();
        if (++toolCalls > this.limits.maxToolCalls) { controller.abort("Agent run reached the tool-call budget."); throw new Error("Agent run reached the tool-call budget."); }
        return toolCalls;
      },
      recordToolOutput: chars => {
        check();
        if (!Number.isFinite(chars) || chars < 0) throw new Error("Invalid tool output size.");
        toolOutputChars += chars;
        if (toolOutputChars > this.limits.maxToolOutputChars) { controller.abort("Agent run exceeded its tool-output budget."); throw new Error("Agent run exceeded its tool-output budget."); }
        return toolOutputChars;
      },
      recordAssistantOutput: chars => {
        check();
        if (!Number.isFinite(chars) || chars < 0) throw new Error("Invalid assistant output size.");
        assistantChars += chars;
        if (assistantChars > this.limits.maxAssistantChars) { controller.abort("Assistant response exceeded its output budget."); throw new Error("Assistant response exceeded its output budget."); }
        return assistantChars;
      },
      snapshot: () => ({ sessionId, runId, startedAt, deadlineAt, toolCalls, toolOutputChars, assistantChars, aborted: controller.signal.aborted }),
      abort: reason => controller.abort(reason || "Cancelled by user"),
      pauseDeadline: () => {
        if (pausedAt !== null || finished) return;
        pausedAt = Date.now();
        if (timer) clearTimeout(timer);
      },
      resumeDeadline: () => {
        if (pausedAt === null || finished) return;
        deadlineAt += Date.now() - pausedAt;
        pausedAt = null;
        armDeadline();
      },
      finish: () => {
        if (finished) return;
        finished = true;
        if (timer) clearTimeout(timer);
        this.active.delete(sessionId);
      }
    };
    this.active.set(sessionId, lease);
    return lease;
  }

  cancel(sessionId: string, reason = "Cancelled by user") {
    const lease = this.active.get(sessionId);
    if (!lease) return false;
    lease.abort(reason);
    return true;
  }

  cancelAll(reason = "Browser is shutting down") {
    for (const lease of this.active.values()) lease.abort(reason);
  }

  get activeCount() { return this.active.size; }
  get activeSessionIds() { return [...this.active.keys()]; }
}
