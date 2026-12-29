import { contextBridge, ipcRenderer } from "electron";
import { BrowserAPI, BrowserTab, CreateTabOptions, IPC, TabId } from "@browser/shared";

const api: BrowserAPI = {
  tabs: {
    list: () => ipcRenderer.invoke(IPC.tabsList) as Promise<BrowserTab[]>,
    create: (options?: CreateTabOptions) => ipcRenderer.invoke(IPC.tabsCreate, options) as Promise<BrowserTab>,
    activate: (id: TabId) => ipcRenderer.invoke(IPC.tabsActivate, id),
    close: (id: TabId) => ipcRenderer.invoke(IPC.tabsClose, id),
    navigate: (id: TabId, input: string) => ipcRenderer.invoke(IPC.tabsNavigate, id, input),
    back: (id: TabId) => ipcRenderer.invoke(IPC.tabsBack, id),
    forward: (id: TabId) => ipcRenderer.invoke(IPC.tabsForward, id),
    reload: (id: TabId) => ipcRenderer.invoke(IPC.tabsReload, id)
  },
  onTabsChanged(callback) {
    const listener = (_event: Electron.IpcRendererEvent, tabs: BrowserTab[]) => callback(tabs);
    ipcRenderer.on(IPC.tabsChanged, listener);
    return () => ipcRenderer.removeListener(IPC.tabsChanged, listener);
  }
};

contextBridge.exposeInMainWorld("browser", api);
