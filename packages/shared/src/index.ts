export type TabId = string;
export interface BrowserTab { id: TabId; title: string; url: string; loading: boolean; canGoBack: boolean; canGoForward: boolean; active: boolean; error?: string; }
export interface CreateTabOptions { url?: string; active?: boolean; }
export interface NavigationResult { tabId: TabId; url: string; }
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
}
export interface McpServerState {
  id: string; name: string; transport: McpTransportKind; enabled: boolean;
  status: McpConnectionStatus; error?: string; serverInfo?: { name?: string; version?: string };
  primitives: McpPrimitive[];
}
export interface McpToolCallResult { result: unknown; durationMs: number; }
export interface BrowserAPI {
  tabs: {
    list(): Promise<BrowserTab[]>; create(options?: CreateTabOptions): Promise<BrowserTab>;
    activate(tabId: TabId): Promise<void>; close(tabId: TabId): Promise<void>;
    navigate(tabId: TabId, input: string): Promise<NavigationResult>;
    back(tabId: TabId): Promise<void>; forward(tabId: TabId): Promise<void>; reload(tabId: TabId): Promise<void>;
  };
  mcp: {
    list(): Promise<McpServerState[]>;
    add(config: Omit<McpServerConfig, "id">): Promise<McpServerState[]>;
    remove(serverId: string): Promise<McpServerState[]>;
    setEnabled(serverId: string, enabled: boolean): Promise<McpServerState[]>;
    reconnect(serverId: string): Promise<McpServerState[]>;
    callTool(serverId: string, name: string, args: Record<string, unknown>, requestId: string): Promise<McpToolCallResult>;
    cancelToolCall(requestId: string): Promise<void>;
    onChanged(callback: (servers: McpServerState[]) => void): () => void;
  };
  onTabsChanged(callback: (tabs: BrowserTab[]) => void): () => void;
}
export const IPC = {
  tabsList: "tabs:list", tabsCreate: "tabs:create", tabsActivate: "tabs:activate", tabsClose: "tabs:close",
  tabsNavigate: "tabs:navigate", tabsBack: "tabs:back", tabsForward: "tabs:forward", tabsReload: "tabs:reload",
  tabsChanged: "tabs:changed", mcpList: "mcp:list", mcpAdd: "mcp:add", mcpRemove: "mcp:remove",
  mcpSetEnabled: "mcp:set-enabled", mcpReconnect: "mcp:reconnect", mcpCallTool: "mcp:call-tool", mcpCancelTool: "mcp:cancel-tool", mcpChanged: "mcp:changed"
} as const;
