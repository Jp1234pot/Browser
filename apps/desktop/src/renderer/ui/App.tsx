import { FormEvent, useEffect, useState } from "react";
import type { BrowserTab } from "@browser/shared";
import Assistant from "./Assistant";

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
  return <Assistant />;
}

export default function App() {
  const surface = new URLSearchParams(window.location.search).get("surface");
  return surface === "chrome" ? <ChromeSurface /> : <SidebarSurface />;
}
