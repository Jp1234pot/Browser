import { contextBridge, ipcRenderer } from "electron";
import { AddressSuggestion, AgentAPI, AgentEvent, AgentTaskInfo, Bookmark, BrowserAPI, BrowserTab, ChatGPTApprovalDecision, ChatGPTMcpStatus, ClosedTab, CreateTabOptions, HistoryEntry, IPC, McpApprovalDecision, McpApprovalRequest, McpServerState, McpServerStatus, McpToolCallResult, McpToolSummary, TabId } from "@browser/shared";
const agent: AgentAPI = {
  send: (message, sessionId) => ipcRenderer.invoke(IPC.agentSend, message, sessionId) as Promise<string>,
  cancel: sessionId => ipcRenderer.invoke(IPC.agentCancel, sessionId),
  approve: (approvalId, decision) => ipcRenderer.invoke(IPC.agentApprove, approvalId, decision),
  answerHuman: (questionId, answer) => ipcRenderer.invoke(IPC.agentAnswerHuman, questionId, answer),
  replayLast: sessionId => ipcRenderer.invoke(IPC.agentReplayLast, sessionId),
  listTasks: () => ipcRenderer.invoke("agent:list-tasks") as Promise<AgentTaskInfo[]>,
  getTask: taskId => ipcRenderer.invoke("agent:get-task", taskId) as Promise<AgentTaskInfo | null>,
  resumeTask: taskId => ipcRenderer.invoke("agent:resume-task", taskId) as Promise<string>,
  getConfig: () => ipcRenderer.invoke(IPC.agentGetConfig),
  saveConfig: config => ipcRenderer.invoke(IPC.agentSaveConfig, config),
  onEvent(callback) {
    const listener = (_event: Electron.IpcRendererEvent, value: AgentEvent) => callback(value);
    ipcRenderer.on(IPC.agentEvent, listener);
    return () => ipcRenderer.removeListener(IPC.agentEvent, listener);
  }
};
const api: BrowserAPI = {
  chrome: { setExpanded: expanded => ipcRenderer.invoke(IPC.chromeSetExpanded, expanded) },
  agent,
  chatgpt: {
    status: () => ipcRenderer.invoke(IPC.chatgptStatus) as Promise<ChatGPTMcpStatus>,
    start: () => ipcRenderer.invoke(IPC.chatgptStart) as Promise<ChatGPTMcpStatus>,
    stop: () => ipcRenderer.invoke(IPC.chatgptStop) as Promise<ChatGPTMcpStatus>,
    resolveApproval: (id: string, decision: ChatGPTApprovalDecision) => ipcRenderer.invoke(IPC.chatgptApprovalResolve, id, decision)
  },
  tabs: {
    list: () => ipcRenderer.invoke(IPC.tabsList) as Promise<BrowserTab[]>,
    create: (options?: CreateTabOptions) => ipcRenderer.invoke(IPC.tabsCreate, options) as Promise<BrowserTab>,
    activate: (id: TabId) => ipcRenderer.invoke(IPC.tabsActivate, id),
    close: (id: TabId) => ipcRenderer.invoke(IPC.tabsClose, id),
    navigate: (id: TabId, input: string) => ipcRenderer.invoke(IPC.tabsNavigate, id, input),
    back: (id: TabId) => ipcRenderer.invoke(IPC.tabsBack, id),
    forward: (id: TabId) => ipcRenderer.invoke(IPC.tabsForward, id),
    reload: (id: TabId) => ipcRenderer.invoke(IPC.tabsReload, id),
    listClosed: () => ipcRenderer.invoke(IPC.tabsClosedList) as Promise<ClosedTab[]>,
    reopenClosed: (id?: string) => ipcRenderer.invoke(IPC.tabsReopenClosed, id) as Promise<BrowserTab | null>
  },
  history: {
    list: (query?: string, limit?: number) => ipcRenderer.invoke(IPC.historyList, query, limit) as Promise<HistoryEntry[]>,
    autocomplete: (query: string, limit?: number) => ipcRenderer.invoke(IPC.historyAutocomplete, query, limit) as Promise<AddressSuggestion[]>
  },
  bookmarks: {
    list: () => ipcRenderer.invoke(IPC.bookmarksList) as Promise<Bookmark[]>,
    add: (url: string, title: string) => ipcRenderer.invoke(IPC.bookmarksAdd, url, title) as Promise<Bookmark>,
    remove: (id: string) => ipcRenderer.invoke(IPC.bookmarksRemove, id)
  },
  mcp: {
    list: () => ipcRenderer.invoke(IPC.mcpList) as Promise<McpServerState[]>,
    add: config => ipcRenderer.invoke(IPC.mcpAdd, config) as Promise<McpServerState[]>,
    remove: id => ipcRenderer.invoke(IPC.mcpRemove, id) as Promise<McpServerState[]>,
    setEnabled: (id, enabled) => ipcRenderer.invoke(IPC.mcpSetEnabled, id, enabled) as Promise<McpServerState[]>,
    setToolEnabled: (id, name, enabled) => ipcRenderer.invoke(IPC.mcpSetToolEnabled, id, name, enabled) as Promise<McpServerState[]>,
    reconnect: id => ipcRenderer.invoke(IPC.mcpReconnect, id) as Promise<McpServerState[]>,
    callTool: (id, name, args, requestId) => ipcRenderer.invoke(IPC.mcpCallTool, id, name, args, requestId) as Promise<McpToolCallResult>,
    cancelToolCall: requestId => ipcRenderer.invoke(IPC.mcpCancelTool, requestId),
    resolveApproval: (approvalId, decision: McpApprovalDecision) => ipcRenderer.invoke(IPC.mcpApprovalResolve, approvalId, decision),
    listTools: (serverId?: string) => ipcRenderer.invoke(IPC.mcpListTools, serverId) as Promise<McpToolSummary[]>,
    serverStatus: () => ipcRenderer.invoke(IPC.mcpServerStatus) as Promise<McpServerStatus[]>,
    onApprovalRequest(callback: (request: McpApprovalRequest) => void) {
      const listener = (_event: Electron.IpcRendererEvent, request: McpApprovalRequest) => callback(request);
      ipcRenderer.on(IPC.mcpApprovalRequest, listener);
      return () => ipcRenderer.removeListener(IPC.mcpApprovalRequest, listener);
    },
    onChanged(callback) {
      const listener = (_event: Electron.IpcRendererEvent, servers: McpServerState[]) => callback(servers);
      ipcRenderer.on(IPC.mcpChanged, listener);
      return () => ipcRenderer.removeListener(IPC.mcpChanged, listener);
    }
  },
  onTabsChanged(callback) {
    const listener = (_event: Electron.IpcRendererEvent, tabs: BrowserTab[]) => callback(tabs);
    ipcRenderer.on(IPC.tabsChanged, listener);
    return () => ipcRenderer.removeListener(IPC.tabsChanged, listener);
  }
};
contextBridge.exposeInMainWorld("browser", api);
