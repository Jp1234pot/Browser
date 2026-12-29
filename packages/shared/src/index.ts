export type TabId = string;

export interface BrowserTab {
  id: TabId;
  title: string;
  url: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  active: boolean;
  error?: string;
}

export interface CreateTabOptions {
  url?: string;
  active?: boolean;
}

export interface NavigationResult {
  tabId: TabId;
  url: string;
}

export interface BrowserAPI {
  tabs: {
    list(): Promise<BrowserTab[]>;
    create(options?: CreateTabOptions): Promise<BrowserTab>;
    activate(tabId: TabId): Promise<void>;
    close(tabId: TabId): Promise<void>;
    navigate(tabId: TabId, input: string): Promise<NavigationResult>;
    back(tabId: TabId): Promise<void>;
    forward(tabId: TabId): Promise<void>;
    reload(tabId: TabId): Promise<void>;
  };
  onTabsChanged(callback: (tabs: BrowserTab[]) => void): () => void;
}

export const IPC = {
  tabsList: "tabs:list",
  tabsCreate: "tabs:create",
  tabsActivate: "tabs:activate",
  tabsClose: "tabs:close",
  tabsNavigate: "tabs:navigate",
  tabsBack: "tabs:back",
  tabsForward: "tabs:forward",
  tabsReload: "tabs:reload",
  tabsChanged: "tabs:changed"
} as const;
