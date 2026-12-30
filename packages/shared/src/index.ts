export type TabId = string;
export interface BrowserTab { id: TabId; title: string; url: string; loading: boolean; canGoBack: boolean; canGoForward: boolean; active: boolean; agent?: boolean; error?: string; }
export interface CreateTabOptions { url?: string; active?: boolean; }
export interface NavigationResult { tabId: TabId; url: string; }
export interface HistoryEntry { url: string; title: string; visitCount: number; lastVisited: number; }
export interface Bookmark { id: string; url: string; title: string; createdAt: number; }
export interface ClosedTab { id: string; title: string; url: string; closedAt: number; }
export interface AddressSuggestion extends HistoryEntry { source: "history" | "bookmark"; bookmarked: boolean; }
export type McpTransportKind = "stdio" | "http";
export type McpConnectionStatus = "disabled" | "disconnected" | "connecting" | "connected" | "reconnecting" | "error";
export interface McpServerConfig {
  id: string; name: string; enabled: boolean; transport: McpTransportKind;
  command?: string; args?: string[]; cwd?: string; env?: Record<string, string>;
  url?: string; bearerTokenEnv?: string; headers?: Record<string, string>;
}
export interface McpPrimitive {
  id: string; serverId: string; name: string; title?: string; description?: string;
  kind: "tool" | "resource" | "prompt"; inputSchema?: Record<string, unknown>;
  outputSchema?: Record<string, unknown>; uri?: string; mimeType?: string;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean }; enabled?: boolean;
}
export interface McpServerState {
  id: string; name: string; transport: McpTransportKind; enabled: boolean;
  status: McpConnectionStatus; error?: string; serverInfo?: { name?: string; version?: string };
  primitives: McpPrimitive[];
}
export interface McpToolCallResult { result: unknown; durationMs: number; }
export type McpRiskKind = "read" | "write" | "code" | "file" | "auth" | "form";
export type McpApprovalDecision = "once" | "allow" | "deny";
export interface McpApprovalRequest {
  approvalId: string; callId?: string; serverId: string; toolName: string; risk: McpRiskKind;
  targetOrigin?: string; targetUrl?: string; argumentsPreview: string; reason: string;
  allowSession: boolean; expiresAt: number;
}
export type ChatGPTApprovalDecision = "allow" | "deny";
export interface ChatGPTMcpStatus { running: boolean; url: string | null; port: number | null; scope: "loopback-only"; remoteReady: boolean; toolCount: number; warning: string; }
export interface McpToolSummary { serverId: string; name: string; enabled: boolean; risk: McpRiskKind; description?: string; }
export interface McpServerStatus { id: string; name: string; status: McpConnectionStatus; enabled: boolean; error?: string; }
export type LlmProvider = "openai-compatible" | "anthropic";
export interface LlmConfig { provider: LlmProvider; baseUrl: string; model: string; apiKey: string; }
export interface AgentToolCall { id: string; name: string; serverId?: string; arguments: Record<string, unknown>; }
export interface AgentMutationEvidence {
  tool: string;
  beforeUrl: string;
  afterUrl: string;
  urlChanged: boolean;
  titleChanged: boolean;
  domChanged: boolean;
  domTruncated: boolean;
  elementsBefore: number;
  elementsAfter: number;
  storageChanges: Array<{ area: "localStorage" | "sessionStorage"; key: string; change: "added" | "removed" | "changed" }>;
  cookieChanges: Array<{ cookie: string; change: "added" | "removed" | "changed" }>;
  formChanges: Array<{ field: string; change: "added" | "removed" | "changed"; sensitive: boolean }>;
}
export type AgentEvent =
  | { type: "session"; sessionId: string }
  | { type: "token"; text: string }
  | { type: "status"; message: string }
  | { type: "tool-start"; call: AgentToolCall; domain: string }
  | { type: "approval"; approvalId: string; call: AgentToolCall; domain: string; reason: string; request?: McpApprovalRequest }
  | { type: "human-question"; questionId: string; callId: string; question: string }
  | { type: "tool-result"; callId: string; result: unknown; durationMs: number; error?: string; mutationEvidence?: AgentMutationEvidence; mutationCaptureError?: string }
  | { type: "done" }
  | { type: "error"; message: string };
export interface AgentTaskInfo {
  version: 1;
  taskId: string;
  sessionId: string;
  runId: string;
  goal: string;
  status: "running" | "interrupted" | "completed" | "failed" | "cancelled" | "turn-limit";
  planSteps: Array<{ id: string; tool: string; argsHash: string; status: "planned" | "running" | "completed" | "denied" | "failed"; attempts: number; updatedAt: number }>;
  completedStepIds: string[];
  visitedUrls: string[];
  pendingCheckpoints: Array<{ id: string; stepId: string; kind: "form-submit" | "checkout-payment" | "file-upload" | "delete"; tool: string; target: string; status: "pending" | "approved" | "denied"; createdAt: number }>;
  lastError: { code: string; message: string; at: number } | null;
  actionFingerprints: string[];
  createdAt: number;
  updatedAt: number;
}
export interface AgentAPI {
  send(message: string, sessionId?: string): Promise<string>;
  cancel(sessionId: string): Promise<void>;
  approve(approvalId: string, decision: "once" | "allow" | "deny"): Promise<void>;
  answerHuman(questionId: string, answer: string): Promise<void>;
  replayLast(sessionId: string): Promise<{ runId: string; eventCount: number; truncated: boolean; userMessage: string }>;
  listTasks(): Promise<AgentTaskInfo[]>;
  getTask(taskId: string): Promise<AgentTaskInfo | null>;
  resumeTask(taskId: string): Promise<string>;
  getConfig(): Promise<(Omit<LlmConfig, "apiKey"> & { configured: boolean }) | null>;
  saveConfig(config: LlmConfig): Promise<void>;
  onEvent(callback: (event: AgentEvent) => void): () => void;
}
export interface BrowserAPI {
  chrome: { setExpanded(expanded: boolean): Promise<void>; };
  tabs: {
    list(): Promise<BrowserTab[]>; create(options?: CreateTabOptions): Promise<BrowserTab>;
    activate(tabId: TabId): Promise<void>; close(tabId: TabId): Promise<void>;
    navigate(tabId: TabId, input: string): Promise<NavigationResult>;
    back(tabId: TabId): Promise<void>; forward(tabId: TabId): Promise<void>; reload(tabId: TabId): Promise<void>;
    listClosed(): Promise<ClosedTab[]>; reopenClosed(id?: string): Promise<BrowserTab | null>;
  };
  history: { list(query?: string, limit?: number): Promise<HistoryEntry[]>; autocomplete(query: string, limit?: number): Promise<AddressSuggestion[]>; };
  bookmarks: { list(): Promise<Bookmark[]>; add(url: string, title: string): Promise<Bookmark>; remove(id: string): Promise<void>; };
  agent: AgentAPI;
  chatgpt: { status(): Promise<ChatGPTMcpStatus>; start(): Promise<ChatGPTMcpStatus>; stop(): Promise<ChatGPTMcpStatus>; resolveApproval(approvalId: string, decision: ChatGPTApprovalDecision): Promise<void>; };
  mcp: {
    list(): Promise<McpServerState[]>;
    add(config: Omit<McpServerConfig, "id">): Promise<McpServerState[]>;
    remove(serverId: string): Promise<McpServerState[]>;
    setEnabled(serverId: string, enabled: boolean): Promise<McpServerState[]>;
    setToolEnabled(serverId: string, toolName: string, enabled: boolean): Promise<McpServerState[]>;
    reconnect(serverId: string): Promise<McpServerState[]>;
    callTool(serverId: string, name: string, args: Record<string, unknown>, requestId: string): Promise<McpToolCallResult>;
    cancelToolCall(requestId: string): Promise<void>;
    resolveApproval(approvalId: string, decision: McpApprovalDecision): Promise<void>;
    listTools(serverId?: string): Promise<McpToolSummary[]>;
    serverStatus(): Promise<McpServerStatus[]>;
    onApprovalRequest(callback: (request: McpApprovalRequest) => void): () => void;
    onChanged(callback: (servers: McpServerState[]) => void): () => void;
  };
  onTabsChanged(callback: (tabs: BrowserTab[]) => void): () => void;
}
export const IPC = {
  tabsList: "tabs:list", tabsCreate: "tabs:create", tabsActivate: "tabs:activate", tabsClose: "tabs:close",
  tabsNavigate: "tabs:navigate", tabsBack: "tabs:back", tabsForward: "tabs:forward", tabsReload: "tabs:reload",
  chromeSetExpanded: "chrome:set-expanded", tabsChanged: "tabs:changed", tabsClosedList: "tabs:closed-list", tabsReopenClosed: "tabs:reopen-closed",
  historyList: "history:list", historyAutocomplete: "history:autocomplete",
  bookmarksList: "bookmarks:list", bookmarksAdd: "bookmarks:add", bookmarksRemove: "bookmarks:remove",
  chatgptStatus: "chatgpt:status", chatgptStart: "chatgpt:start", chatgptStop: "chatgpt:stop", chatgptApprovalResolve: "chatgpt:approval-resolve",
  mcpList: "mcp:list", mcpAdd: "mcp:add", mcpRemove: "mcp:remove",
  mcpSetEnabled: "mcp:set-enabled", mcpSetToolEnabled: "mcp:set-tool-enabled", mcpReconnect: "mcp:reconnect", mcpCallTool: "mcp:call-tool", mcpCancelTool: "mcp:cancel-tool", mcpApprovalRequest: "mcp:approval-request", mcpApprovalResolve: "mcp:approval-resolve", mcpListTools: "mcp:list-tools", mcpServerStatus: "mcp:server-status", agentSend: "agent:send", agentCancel: "agent:cancel", agentApprove: "agent:approve", agentAnswerHuman: "agent:answer-human", agentReplayLast: "agent:replay-last", agentGetConfig: "agent:get-config", agentSaveConfig: "agent:save-config", agentEvent: "agent:event", mcpChanged: "mcp:changed"
} as const;
