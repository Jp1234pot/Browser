import { randomUUID } from "node:crypto";
type PendingQuestion = { sessionId: string; resolve: (answer: string) => void; reject: (error: Error) => void };
export type HumanQuestionNotice = { questionId: string; callId: string; question: string };
export class HumanQuestionBroker {
  private pending = new Map<string, PendingQuestion>();
  ask(sessionId: string, callId: string, question: string, signal: AbortSignal, notify: (notice: HumanQuestionNotice) => void): Promise<string> {
    if (typeof question !== "string" || !question.trim() || question.trim().length > 2000) throw new Error("Human question must contain 1 to 2,000 characters.");
    const questionId = randomUUID();
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (error?: Error, answer?: string) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal.removeEventListener("abort", abort);
        this.pending.delete(questionId);
        if (error) reject(error); else resolve(answer ?? "");
      };
      const abort = () => finish(new Error(String(signal.reason ?? "Human question cancelled.")));
      const timer = setTimeout(() => finish(new Error("Human question timed out after four minutes.")), 240000);
      this.pending.set(questionId, { sessionId, resolve: answer => finish(undefined, answer), reject: error => finish(error) });
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort(); else notify({ questionId, callId, question: question.trim() });
    });
  }
  answer(questionId: string, answer: string): boolean {
    if (typeof questionId !== "string" || !questionId || questionId.length > 120 || typeof answer !== "string" || !answer.trim() || answer.length > 8000) throw new Error("Human answer must contain 1 to 8,000 characters.");
    const pending = this.pending.get(questionId);
    if (!pending) return false;
    pending.resolve(answer.trim());
    return true;
  }
  cancelSession(sessionId: string): void {
    for (const [questionId, pending] of this.pending) if (pending.sessionId === sessionId) {
      pending.reject(new Error("Human question cancelled with its agent session."));
      this.pending.delete(questionId);
    }
  }
  close(): void {
    for (const pending of this.pending.values()) pending.reject(new Error("Agent is shutting down."));
    this.pending.clear();
  }
  get size() { return this.pending.size; }
}
