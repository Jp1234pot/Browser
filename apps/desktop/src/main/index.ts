import { app, BaseWindow, WebContentsView, ipcMain, screen, session } from "electron";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { BrowserTab, CreateTabOptions, IPC, TabId } from "@browser/shared";
import { initializeMcpHost, registerMcpIpc, shutdownMcpHost } from "./mcp-host";
import { registerAgentIpc, shutdownAgent } from "./agent";
import { registerChatGPTMcpIpc, setChatGPTMcpHost, shutdownChatGPTMcp, stopChatGPTMcp } from "./chatgpt-mcp";
import { setBrowserToolHost } from "./browser-tools";
import { setNativeBrowserHost } from "./browser-native";
import { browserSessionPartition } from "./browser-session";
import { isSafeNavigationUrl } from "./mcp-policy";
import { addBookmark, autocomplete, closeTab as persistClosedTab, getOpenTabs, initializeStore, listBookmarks, listClosedTabs, listHistory, recordVisit, removeBookmark, saveTabs, shutdownStore, takeClosedTab, updateVisitTitle } from "./store";

const CHROME_HEIGHT = 112;
const SIDEBAR_WIDTH = 360;
const DEFAULT_URL = "https://www.google.com";
const tabs = new Map<TabId, { state: BrowserTab; view: WebContentsView; session: Electron.Session }>();
const trustedShellIds = new Set<number>();

let window: BaseWindow;
let chrome: WebContentsView;
let sidebar: WebContentsView;
let activeTabId: TabId | null = null;
const agentReturnTabs = new Map<TabId, TabId | null>();
let restoringTabs = false;
let chromeHeight = CHROME_HEIGHT;

function normalizeInput(input: string): string {
  const value = input.trim();
  if (!value) return DEFAULT_URL;
  if (value === "about:blank") return value;
  try {
    const url = new URL(value);
    if (url.protocol === "http:" || url.protocol === "https:") return url.toString();
  } catch {
    if (/^[\w-]+(\.[\w-]+)+(\/.*)?$/.test(value)) return `https://${value}`;
  }
  return `https://www.google.com/search?q=${encodeURIComponent(value)}`;
}

function assertTrustedShell(event: Electron.IpcMainInvokeEvent): void {
  if (!trustedShellIds.has(event.sender.id)) throw new Error("IPC sender is not a trusted application surface");
  if (event.senderFrame !== event.sender.mainFrame) throw new Error("IPC is restricted to the top-level application frame");
  const frameUrl = event.senderFrame?.url;
  if (!frameUrl) throw new Error("IPC sender frame is unavailable");
  try {
    const url = new URL(frameUrl);
    const isPackagedShell = url.protocol === "file:" && url.pathname.endsWith("/index.html");
    const devUrl = process.env.VITE_DEV_SERVER_URL;
    const isDevelopmentShell = Boolean(devUrl && url.origin === new URL(devUrl).origin);
    if (!isPackagedShell && !isDevelopmentShell) throw new Error("IPC sender is not running the trusted application UI");
  } catch {
    throw new Error("IPC sender URL is not trusted");
  }
}

function snapshot(): BrowserTab[] {
  return [...tabs.values()].map(({ state }) => ({ ...state, active: state.id === activeTabId }));
}
function persistTabs() {
  const normalTabs = [...tabs.values()].filter(item => !item.state.agent).map(item => item.state);
  const savedActiveId = activeTabId && tabs.get(activeTabId)?.state.agent ? agentReturnTabs.get(activeTabId) ?? null : activeTabId;
  saveTabs(normalTabs, savedActiveId && normalTabs.some(tab => tab.id === savedActiveId) ? savedActiveId : normalTabs[0]?.id ?? null);
}

function layout(): void {
  if (!window || window.isDestroyed()) return;
  const { width, height } = window.getContentBounds(); // WebContentsView bounds are DIP, so do not multiply by display scaleFactor.
  chrome.setBounds({ x: 0, y: 0, width, height: chromeHeight });
  sidebar.setBounds({ x: Math.max(0, width - SIDEBAR_WIDTH), y: chromeHeight, width: Math.min(SIDEBAR_WIDTH, width), height: Math.max(0, height - chromeHeight) });
  for (const [id, item] of tabs) {
    item.view.setBounds(id === activeTabId
      ? { x: 0, y: chromeHeight, width: Math.max(0, width - Math.min(SIDEBAR_WIDTH, width)), height: Math.max(0, height - chromeHeight) }
      : { x: 0, y: chromeHeight, width: 0, height: 0 });
  }
}

function raiseApplicationSurfaces(): void {
  window.contentView.removeChildView(chrome);
  window.contentView.removeChildView(sidebar);
  window.contentView.addChildView(chrome);
  window.contentView.addChildView(sidebar);
}

function publishTabs(): void {
  if (!restoringTabs) persistTabs();
  const state = snapshot();
  if (!chrome.webContents.isDestroyed()) chrome.webContents.send(IPC.tabsChanged, state);
  if (!sidebar.webContents.isDestroyed()) sidebar.webContents.send(IPC.tabsChanged, state);
  layout();
}

function safeWebContents(view: WebContentsView, allowPopups = true, agent = false): void {
  view.webContents.setWindowOpenHandler(({ url }) => {
    if (allowPopups && isSafeNavigationUrl(url)) {
      const previousTabId = activeTabId;
      void createTab({ url, active: true }, undefined, agent).then(tab => { if (agent) agentReturnTabs.set(tab.id, previousTabId); });
    }
    return { action: "deny" };
  });
  view.webContents.on("will-navigate", (event, url) => {
    if (!isSafeNavigationUrl(url)) event.preventDefault();
  });
  view.webContents.on("will-redirect", (event, url) => {
    if (!isSafeNavigationUrl(url)) event.preventDefault();
  });
}

function agentRootTabId(tabId?: TabId): TabId | undefined {
  let current = tabId;
  const visited = new Set<TabId>();
  while (current && !visited.has(current)) {
    visited.add(current);
    const parent = agentReturnTabs.get(current);
    if (!parent || !tabs.get(parent)?.state.agent) return current;
    current = parent;
  }
  return current;
}
function closeAgentTabTree(tabId: TabId): TabId | null {
  const tab = tabs.get(tabId);
  if (!tab?.state.agent) return activeTabId;
  for (const [childId, parentId] of [...agentReturnTabs]) if (parentId === tabId) closeAgentTabTree(childId);
  const restoreTabId = agentReturnTabs.get(tabId) ?? null;
  agentReturnTabs.delete(tabId);
  window.contentView.removeChildView(tab.view);
  tab.view.webContents.close();
  tabs.delete(tabId);
  void Promise.all([tab.session.clearStorageData(), tab.session.clearCache()]).catch(() => undefined);
  if (activeTabId === tabId) activeTabId = restoreTabId && tabs.has(restoreTabId) ? restoreTabId : [...tabs.values()].find(item => item.state.agent)?.state.id ?? null;
  return activeTabId;
}

async function createTab(options: CreateTabOptions = {}, restored?: { id: string; title: string }, agent = false): Promise<BrowserTab> {
  if (!options || typeof options !== "object" || Array.isArray(options) || (options.url !== undefined && (typeof options.url !== "string" || options.url.length > 8192)) || (options.active !== undefined && typeof options.active !== "boolean")) throw new Error("Invalid tab options");
  if (!restored && tabs.size >= 100) throw new Error("The maximum of 100 open tabs has been reached");
  const id = restored?.id ?? randomUUID();
  const ses = session.fromPartition(browserSessionPartition(id, agent));
  ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  const view = new WebContentsView({
    webPreferences: {
      session: ses,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false
    }
  });
  const state: BrowserTab = {
    id,
    title: restored?.title || "New tab",
    url: options.url ? normalizeInput(options.url) : "about:blank",
    loading: Boolean(options.url),
    canGoBack: false,
    canGoForward: false,
    active: false,
    ...(agent ? { agent: true } : {})
  };
  if (agent) agentReturnTabs.set(id, activeTabId);
  tabs.set(id, { state, view, session: ses });
  window.contentView.addChildView(view);
  safeWebContents(view, true, agent);
  view.webContents.on("page-title-updated", (_event, title) => {
    state.title = title;
    if (!agent) updateVisitTitle(state.url, title);
    publishTabs();
  });
  view.webContents.on("did-start-loading", () => {
    state.loading = true;
    state.error = undefined;
    publishTabs();
  });
  view.webContents.on("did-stop-loading", () => {
    state.loading = false;
    state.url = view.webContents.getURL();
    state.canGoBack = view.webContents.navigationHistory.canGoBack();
    state.canGoForward = view.webContents.navigationHistory.canGoForward();
    publishTabs();
  });
  view.webContents.on("did-navigate", (_event, url) => {
    state.url = url;
    if (!restoringTabs && !agent) recordVisit(url, state.title || url);
    state.canGoBack = view.webContents.navigationHistory.canGoBack();
    state.canGoForward = view.webContents.navigationHistory.canGoForward();
    publishTabs();
  });
  view.webContents.on("did-fail-load", (_event, code, description, _url, isMainFrame) => {
    if (isMainFrame && code !== -3) {
      state.loading = false;
      state.error = description;
      publishTabs();
    }
  });
  if (options.active !== false || !activeTabId) activeTabId = id;
  if (!restoringTabs && !agent) persistTabs();
  raiseApplicationSurfaces();
  if (options.url) await view.webContents.loadURL(state.url);
  publishTabs();
  return { ...state, active: id === activeTabId };
}

function requireTab(id: TabId) {
  const tab = tabs.get(id);
  if (!tab) throw new Error(`Unknown tab: ${id}`);
  return tab;
}

function registerIpc(): void {
  ipcMain.handle(IPC.chromeSetExpanded, (event, expanded: boolean) => {
    assertTrustedShell(event);
    if (typeof expanded !== "boolean") throw new Error("Invalid chrome expansion state");
    const nextHeight = expanded ? 360 : CHROME_HEIGHT;
    if (chromeHeight !== nextHeight) { chromeHeight = nextHeight; layout(); }
  });
  ipcMain.handle(IPC.tabsList, event => {
    assertTrustedShell(event);
    return snapshot();
  });
  ipcMain.handle(IPC.tabsCreate, (event, options?: CreateTabOptions) => {
    assertTrustedShell(event);
    return createTab(options);
  });
  ipcMain.handle(IPC.tabsActivate, (event, id: TabId) => {
    assertTrustedShell(event);
    requireTab(id);
    activeTabId = id;
    publishTabs();
    requireTab(id).view.webContents.focus();
  });
  ipcMain.handle(IPC.tabsClose, (event, id: TabId) => {
    assertTrustedShell(event);
    const tab = requireTab(id);
    const restoreTabId = tab.state.agent ? agentReturnTabs.get(id) : null;
    const evicted = tab.state.agent ? [] : persistClosedTab(tab.state);
    window.contentView.removeChildView(tab.view);
    tab.view.webContents.close();
    tabs.delete(id);
    if (tab.state.agent) {
      agentReturnTabs.delete(id);
      void Promise.all([tab.session.clearStorageData(), tab.session.clearCache()]).catch(() => undefined);
    }
    for (const evictedId of evicted) {
      const oldSession = session.fromPartition("persist:browser-tab-" + evictedId);
      void Promise.all([oldSession.clearStorageData(), oldSession.clearCache()]).catch(() => undefined);
    }
    if (activeTabId === id) activeTabId = restoreTabId && tabs.has(restoreTabId) ? restoreTabId : tabs.keys().next().value ?? null;
    if (!activeTabId) void createTab();
    else tabs.get(activeTabId)?.view.webContents.focus();
    persistTabs();
    publishTabs();
  });
  ipcMain.handle(IPC.tabsNavigate, async (event, id: TabId, input: string) => {
    assertTrustedShell(event);
    if (typeof input !== "string" || input.length > 8192) throw new Error("Invalid navigation input");
    const tab = requireTab(id);
    const url = normalizeInput(input);
    await tab.view.webContents.loadURL(url);
    return { tabId: id, url };
  });
  ipcMain.handle(IPC.tabsBack, (event, id: TabId) => {
    assertTrustedShell(event);
    const contents = requireTab(id).view.webContents;
    if (contents.navigationHistory.canGoBack()) contents.navigationHistory.goBack();
  });
  ipcMain.handle(IPC.tabsForward, (event, id: TabId) => {
    assertTrustedShell(event);
    const contents = requireTab(id).view.webContents;
    if (contents.navigationHistory.canGoForward()) contents.navigationHistory.goForward();
  });
  ipcMain.handle(IPC.tabsReload, (event, id: TabId) => {
    assertTrustedShell(event);
    requireTab(id).view.webContents.reload();
  });
  ipcMain.handle(IPC.tabsClosedList, event => { assertTrustedShell(event); return listClosedTabs(); });
  ipcMain.handle(IPC.tabsReopenClosed, async (event, id?: string) => {
    assertTrustedShell(event);
    if (id !== undefined && (typeof id !== "string" || id.length > 100)) throw new Error("Invalid closed-tab id");
    const closed = takeClosedTab(id);
    if (!closed) return null;
    return createTab({ url: closed.url, active: true }, { id: closed.id, title: closed.title });
  });
  ipcMain.handle(IPC.historyList, (event, query = "", limit = 100) => {
    assertTrustedShell(event);
    if (typeof query !== "string" || query.length > 512) throw new Error("Invalid history query");
    return listHistory(query, Number.isInteger(limit) ? limit : 100);
  });
  ipcMain.handle(IPC.historyAutocomplete, (event, query = "", limit = 8) => {
    assertTrustedShell(event);
    if (typeof query !== "string" || query.length > 512) throw new Error("Invalid autocomplete query");
    return autocomplete(query, Number.isInteger(limit) ? limit : 8);
  });
  ipcMain.handle(IPC.bookmarksList, event => { assertTrustedShell(event); return listBookmarks(); });
  ipcMain.handle(IPC.bookmarksAdd, (event, url: string, title: string) => {
    assertTrustedShell(event);
    if (typeof url !== "string" || typeof title !== "string" || url.length > 8192 || title.length > 500) throw new Error("Invalid bookmark");
    return addBookmark(url, title);
  });
  ipcMain.handle(IPC.bookmarksRemove, (event, id: string) => {
    assertTrustedShell(event);
    if (typeof id !== "string" || id.length > 100) throw new Error("Invalid bookmark id");
    removeBookmark(id);
  });
  registerMcpIpc(assertTrustedShell, () => [chrome.webContents, sidebar.webContents]);
  registerAgentIpc(assertTrustedShell, () => [sidebar.webContents]);
  registerChatGPTMcpIpc(assertTrustedShell);
}

async function createWindow(): Promise<void> {
  window = new BaseWindow({ width: 1440, height: 920, minWidth: 900, minHeight: 620, title: "Browser" });
  const preload = join(__dirname, "../preload/index.js");
  const shellPreferences = { preload, contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, allowRunningInsecureContent: false };
  chrome = new WebContentsView({ webPreferences: shellPreferences });
  sidebar = new WebContentsView({ webPreferences: shellPreferences });
  safeWebContents(chrome);
  safeWebContents(sidebar);
  trustedShellIds.add(chrome.webContents.id);
  trustedShellIds.add(sidebar.webContents.id);
  window.contentView.addChildView(chrome);
  window.contentView.addChildView(sidebar);
  layout();
  const devUrl = process.env.VITE_DEV_SERVER_URL;
  const loadSurface = (surface: string) => devUrl
    ? chrome.webContents.loadURL(`${devUrl}?surface=${surface}`)
    : chrome.webContents.loadFile(join(__dirname, "../../dist/renderer/index.html"), { query: { surface } });
  await Promise.all([
    loadSurface("chrome"),
    devUrl
      ? sidebar.webContents.loadURL(`${devUrl}?surface=sidebar`)
      : sidebar.webContents.loadFile(join(__dirname, "../../dist/renderer/index.html"), { query: { surface: "sidebar" } })
  ]);
  const recovery = getOpenTabs();
  restoringTabs = true;
  for (const saved of recovery.tabs) {
    try { await createTab({ url: saved.url, active: saved.id === recovery.activeId }, { id: saved.id, title: saved.title }); }
    catch { /* Preserve the saved URL for the next launch if a page cannot currently load. */ }
  }
  restoringTabs = false;
  if (!tabs.size) await createTab({ url: DEFAULT_URL });
  else publishTabs();
  setBrowserToolHost({
    getActivePage: (tabId?: string) => {
      const active = tabId ? tabs.get(tabId) : (() => {
        const current = tabs.get(activeTabId ?? "");
        return current && !current.state.agent ? current : [...tabs.values()].find(item => !item.state.agent);
      })();
      return active ? { state: active.state, webContents: active.view.webContents, session: active.session } : undefined;
    },
    createAgentPage: async (url: string) => {
      const previousTabId = activeTabId;
      const initialUrl = url === "about:blank" || isSafeNavigationUrl(url) ? url : "about:blank";
      const tab = await createTab({ url: initialUrl, active: true }, undefined, true);
      agentReturnTabs.set(tab.id, previousTabId);
      persistTabs();
      return tab.id;
    },
    closeAgentPage: async (tabId: string) => {
      closeAgentTabTree(tabId);
      if (!activeTabId) await createTab();
      else tabs.get(activeTabId)?.view.webContents.focus();
      persistTabs();
      publishTabs();
    }
  });
  setNativeBrowserHost({
    getActivePage: (tabId?: string) => {
      const active = tabId ? tabs.get(tabId) : (() => {
        const current = tabs.get(activeTabId ?? "");
        return current && current.state.agent ? current : [...tabs.values()].find(item => item.state.agent);
      })();
      return active?.state.agent ? { state: active.state, webContents: active.view.webContents } : undefined;
    },
    createAgentPage: async (url: string) => {
      const previousTabId = activeTabId;
      const tab = await createTab({ url, active: true }, undefined, true);
      agentReturnTabs.set(tab.id, previousTabId);
      return tab.id;
    },
    closeAgentPage: async (tabId: string) => {
      closeAgentTabTree(tabId);
      if (activeTabId) tabs.get(activeTabId)?.view.webContents.focus();
      publishTabs();
    },
    listAgentPages: (tabId?: string) => {
      const root = agentRootTabId(tabId);
      return snapshot().filter(tab => tab.agent && agentRootTabId(tab.id) === root);
    },
    activateAgentPage: (tabId: string) => {
      const tab = tabs.get(tabId);
      if (!tab?.state.agent) throw new Error("Unknown Agent tab.");
      activeTabId = tabId;
      publishTabs();
      tab.view.webContents.focus();
    }
  });
  window.on("resize", layout);
  window.on("move", layout);
  window.on("closed", () => {
    void stopChatGPTMcp();
    trustedShellIds.clear();
    for (const { view } of tabs.values()) view.webContents.close();
    tabs.clear();
    agentReturnTabs.clear();
    activeTabId = null;
    chrome.webContents.close();
    sidebar.webContents.close();
  });
}

app.whenReady().then(async () => {
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  await initializeStore();
  registerIpc();
  await createWindow();
  setChatGPTMcpHost({
    getAgentTabs: rootTabId => {
      const root = rootTabId ? agentRootTabId(rootTabId) : [...tabs.values()].find(item => item.state.agent)?.state.id;
      return root ? snapshot().filter(tab => tab.agent && agentRootTabId(tab.id) === root) : [];
    },
    getSurfaces: () => sidebar && !sidebar.webContents.isDestroyed() ? [sidebar.webContents] : []
  });
  screen.on("display-metrics-changed", layout);
  await initializeMcpHost();
  app.on("activate", () => {
    if (BaseWindow.getAllWindows().length === 0) void createWindow();
  });
});

let shuttingDown = false;
app.on("before-quit", event => {
  if (shuttingDown) return;
  event.preventDefault();
  shuttingDown = true;
  shutdownAgent();
  void Promise.all([shutdownMcpHost(), shutdownChatGPTMcp()]).finally(() => { shutdownStore(); app.quit(); });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
