import { FormEvent, useEffect, useState } from "react";
import type { BrowserTab } from "@browser/shared";

function ChromeSurface() {
  const [tabs, setTabs] = useState<BrowserTab[]>([]);
  const [address, setAddress] = useState("");
  const active = tabs.find(tab => tab.active);

  useEffect(() => {
    void window.browser.tabs.list().then(setTabs);
    return window.browser.onTabsChanged(setTabs);
  }, []);

  useEffect(() => { setAddress(active?.url ?? ""); }, [active?.id, active?.url]);

  async function navigate(event: FormEvent) {
    event.preventDefault();
    if (active && address.trim()) await window.browser.tabs.navigate(active.id, address);
  }

  return <main className="flex h-full flex-col gap-2 border-b border-slate-700 bg-slate-900 px-3 py-2 text-slate-100">
    <div className="flex min-w-0 items-center gap-2">
      <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
        {tabs.map(tab => <div key={tab.id} className={`group flex min-w-28 max-w-52 items-center gap-2 rounded-t-lg px-3 py-2 text-sm ${tab.active ? "bg-slate-700" : "bg-slate-800 hover:bg-slate-700"}`}>
          <button className="min-w-0 flex-1 truncate text-left" onClick={() => void window.browser.tabs.activate(tab.id)} title={tab.title}>{tab.loading ? "◌ " : ""}{tab.title}</button>
          <button className="text-slate-400 hover:text-white" aria-label={`Close ${tab.title}`} onClick={() => void window.browser.tabs.close(tab.id)}>×</button>
        </div>)}
      </div>
      <button className="rounded-md px-3 py-1.5 hover:bg-slate-700" onClick={() => void window.browser.tabs.create()}>＋</button>
    </div>
    <div className="flex items-center gap-2">
      <button className="rounded-md px-2 py-1.5 hover:bg-slate-700 disabled:opacity-30" disabled={!active?.canGoBack} onClick={() => active && void window.browser.tabs.back(active.id)}>←</button>
      <button className="rounded-md px-2 py-1.5 hover:bg-slate-700 disabled:opacity-30" disabled={!active?.canGoForward} onClick={() => active && void window.browser.tabs.forward(active.id)}>→</button>
      <button className="rounded-md px-2 py-1.5 hover:bg-slate-700" onClick={() => active && void window.browser.tabs.reload(active.id)}>↻</button>
      <form onSubmit={navigate} className="min-w-0 flex-1">
        <input value={address} onChange={event => setAddress(event.target.value)} placeholder="Search or enter address" className="w-full rounded-lg border border-slate-700 bg-slate-800 px-4 py-2 text-sm outline-none focus:border-indigo-400" />
      </form>
    </div>
  </main>;
}

function SidebarSurface() {
  const [tabs, setTabs] = useState<BrowserTab[]>([]);
  useEffect(() => {
    void window.browser.tabs.list().then(setTabs);
    return window.browser.onTabsChanged(setTabs);
  }, []);
  const active = tabs.find(tab => tab.active);
  return <aside className="flex h-full flex-col bg-slate-900 p-4 text-slate-100">
    <div className="mb-4 flex items-center justify-between">
      <h1 className="text-sm font-semibold tracking-wide">AI ASSISTANT</h1>
      <span className="rounded-full bg-indigo-500/15 px-2 py-1 text-xs text-indigo-300">Ready</span>
    </div>
    <div className="rounded-xl border border-slate-700 bg-slate-800/70 p-3">
      <p className="text-xs uppercase tracking-wider text-slate-400">Current page</p>
      <p className="mt-2 break-words text-sm">{active?.title || "No active tab"}</p>
      <p className="mt-1 break-all text-xs text-slate-400">{active?.url || "Open a page to begin"}</p>
    </div>
    <div className="mt-4 flex-1 rounded-xl border border-dashed border-slate-700 p-3 text-sm text-slate-400">
      The assistant panel is isolated from page content. Connect a trusted AI service in the main process to add page-aware actions.
    </div>
    <div className="mt-3 flex gap-2">
      <input disabled placeholder="Ask about this page…" className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm opacity-60" />
      <button disabled className="rounded-lg bg-indigo-500 px-3 text-sm font-medium opacity-50">Send</button>
    </div>
  </aside>;
}

export default function App() {
  const surface = new URLSearchParams(window.location.search).get("surface");
  return surface === "sidebar" ? <SidebarSurface /> : <ChromeSurface />;
}
