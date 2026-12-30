import { IPC, type McpApprovalDecision } from "@browser/shared";

type PendingApproval = { resolve: (decision: McpApprovalDecision) => void };
type IpcRegistrar<TEvent> = {
  handle(channel: string, listener: (event: TEvent, approvalId: unknown, decision: unknown) => void): void;
};

export function registerMcpApprovalResolveHandler<TEvent>(
  ipc: IpcRegistrar<TEvent>,
  assertTrusted: (event: TEvent) => void,
  pending: Map<string, PendingApproval>
) {
  ipc.handle(IPC.mcpApprovalResolve, (event, approvalId, decision) => {
    assertTrusted(event);
    if (typeof approvalId !== "string" || !approvalId || approvalId.length > 120 ||
      !["once", "allow", "deny"].includes(String(decision))) {
      throw new Error("Invalid MCP approval decision");
    }
    pending.get(approvalId)?.resolve(decision as McpApprovalDecision);
  });
}
