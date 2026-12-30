import { FormEvent, useEffect, useState } from "react";
import type { AddressSuggestion, Bookmark, BrowserTab, ClosedTab, HistoryEntry } from "@browser/shared";
import Assistant from "./Assistant";

function ChromeSurface() {
  const [tabs, setTabs] = useState<BrowserTab[]>([]);
  const [address, setAddress] = useState("");
  const [suggestions, setSuggestions] = useState<AddressSuggestion[]>([]);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);
  const [historyItems, setHistoryItems] = useState<HistoryEntry[]>([]);
  const [closedItems, setClosedItems] = useState<ClosedTab[]>([]);
  const [library, setLibrary] = useState<"history" | "bookmarks" | "closed" | "">("");
  const active = tabs.find(tab => tab.active);
  const bookmarked = bookmarks.find(item => item.url === active?.url);

  useEffect(() => {
    void window.browser.tabs.list().then(setTabs);
    return window.browser.onTabsChanged(setTabs);
  }, []);
  useEffect(() => { setAddress(active?.url ?? ""); }, [active?.id, active?.url]);
  useEffect(() => {
    const query = address.trim();
    if (!query) { setSuggestions([]); return; }
    const timer = setTimeout(() => {
      void window.browser.history.autocomplete(query, 7).then(setSuggestions).catch(() => setSuggestions([]));
    }, 100);
    return () => clearTimeout(timer);
  }, [address]);
  useEffect(() => { void window.browser.bookmarks.list().then(setBookmarks); }, [active?.url]);
  useEffect(() => {
    void window.browser.chrome.setExpanded(Boolean(library || (showSuggestions && address.trim())));
  }, [library, showSuggestions, address]);

  async function goTo(value: string) {
    setAddress(value);
    setShowSuggestions(false);
    setLibrary("");
    if (active) await window.browser.tabs.navigate(active.id, value);
    else await window.browser.tabs.create({ url: value });
  }
  async function navigate(event: FormEvent) {
    event.preventDefault();
    if (address.trim()) await goTo(address.trim());
  }
  async function toggleBookmark() {
    if (!active) return;
    if (bookmarked) await window.browser.bookmarks.remove(bookmarked.id);
    else await window.browser.bookmarks.add(active.url, active.title || active.url);
    setBookmarks(await window.browser.bookmarks.list());
  }
  async function openLibrary(kind: "history" | "bookmarks" | "closed") {
    setShowSuggestions(false);
    if (library === kind) { setLibrary(""); return; }
    setLibrary(kind);
    if (kind === "history") setHistoryItems(await window.browser.history.list("", 100));
    if (kind === "bookmarks") setBookmarks(await window.browser.bookmarks.list());
    if (kind === "closed") setClosedItems(await window.browser.tabs.listClosed());
  }
  return <main className="relative flex h-full flex-col gap-2 border-b border-slate-700 bg-slate-900 px-3 py-2 text-slate-100">
    <div className="flex min-w-0 items-center gap-2">
      <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
        {tabs.map(tab => <div key={tab.id} className={`group flex min-w-28 max-w-52 items-center gap-2 rounded-t-lg px-3 py-2 text-sm ${tab.active ? "bg-slate-700" : "bg-slate-800 hover:bg-slate-700"}`}>
          <button className="min-w-0 flex-1 truncate text-left" onClick={() => void window.browser.tabs.activate(tab.id)} title={tab.title}>{tab.loading ? "◌ " : ""}{tab.title}</button>
          {tab.agent && <span className="rounded bg-indigo-500/20 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-indigo-200">Agent</span>}
          <button className="text-slate-400 hover:text-white" aria-label={"Close " + tab.title} onClick={() => void window.browser.tabs.close(tab.id)}>×</button>
        </div>)}
      </div>
      <button className="rounded-md px-3 py-1.5 hover:bg-slate-700" onClick={() => void window.browser.tabs.create()}>＋</button>
    </div>
    <div className="flex items-center gap-2">
      <button className="rounded-md px-2 py-1.5 hover:bg-slate-700 disabled:opacity-30" disabled={!active?.canGoBack} onClick={() => active && void window.browser.tabs.back(active.id)}>←</button>
      <button className="rounded-md px-2 py-1.5 hover:bg-slate-700 disabled:opacity-30" disabled={!active?.canGoForward} onClick={() => active && void window.browser.tabs.forward(active.id)}>→</button>
      <button className="rounded-md px-2 py-1.5 hover:bg-slate-700" onClick={() => active && void window.browser.tabs.reload(active.id)}>↻</button>
      <form onSubmit={navigate} className="min-w-0 flex-1">
        <input value={address} onFocus={() => setShowSuggestions(true)} onChange={event => { setAddress(event.target.value); setShowSuggestions(true); }} onKeyDown={event => { if (event.key === "Escape") setShowSuggestions(false); }} placeholder="Search or enter address" className="w-full rounded-lg border border-slate-700 bg-slate-800 px-4 py-2 text-sm outline-none focus:border-indigo-400" />
      </form>
      <button title={bookmarked ? "Remove bookmark" : "Bookmark this page"} disabled={!active || !/^https?:\/\//i.test(active.url)} onClick={() => void toggleBookmark()} className="rounded-md px-2 py-1.5 text-amber-300 hover:bg-slate-700">{bookmarked ? "★" : "☆"}</button>
      <button title="History" onClick={() => void openLibrary("history")} className="rounded-md px-2 py-1.5 hover:bg-slate-700">◷</button>
      <button title="Bookmarks" onClick={() => void openLibrary("bookmarks")} className="rounded-md px-2 py-1.5 hover:bg-slate-700">★</button>
      <button title="Recently closed tabs" onClick={() => void openLibrary("closed")} className="rounded-md px-2 py-1.5 hover:bg-slate-700">↶</button>
    </div>
    {showSuggestions && suggestions.length > 0 && <div className="absolute left-16 right-40 top-[88px] z-20 max-h-64 overflow-y-auto rounded-xl border border-slate-700 bg-slate-800 p-1 shadow-2xl">
      {suggestions.map(item => <button key={item.url} onMouseDown={event => event.preventDefault()} onClick={() => void goTo(item.url)} className="flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left hover:bg-slate-700">
        <span className="min-w-0"><span className="block truncate text-xs">{item.title || item.url}</span><span className="block truncate text-[10px] text-slate-400">{item.url}</span></span>
        <span className="shrink-0 text-[10px] text-slate-500">{item.bookmarked ? "★" : item.visitCount + " visits"}</span>
      </button>)}
    </div>}
    {library && <div className="absolute left-3 right-3 top-[88px] z-30 max-h-72 overflow-y-auto rounded-xl border border-slate-700 bg-slate-800 p-3 shadow-2xl">
      <div className="mb-2 flex items-center justify-between"><span className="text-xs font-semibold">{library === "history" ? "History" : library === "bookmarks" ? "Bookmarks" : "Recently closed"}</span><button onClick={() => setLibrary("")} className="text-xs text-slate-400">Close</button></div>
      {library === "history" && historyItems.map(item => <button key={item.url} onClick={() => void goTo(item.url)} className="block w-full rounded-lg px-2 py-2 text-left hover:bg-slate-700"><span className="block truncate text-xs">{item.title}</span><span className="block truncate text-[10px] text-slate-400">{item.url}</span></button>)}
      {library === "bookmarks" && bookmarks.map(item => <div key={item.id} className="flex items-center gap-2 rounded-lg px-2 py-2 hover:bg-slate-700"><button onClick={() => void goTo(item.url)} className="min-w-0 flex-1 text-left"><span className="block truncate text-xs">{item.title}</span><span className="block truncate text-[10px] text-slate-400">{item.url}</span></button><button onClick={async () => setBookmarks(await (async () => { await window.browser.bookmarks.remove(item.id); return window.browser.bookmarks.list(); })())} className="px-2 text-xs text-red-300">Remove</button></div>)}
      {library === "closed" && closedItems.map(item => <button key={item.id} onClick={async () => { await window.browser.tabs.reopenClosed(item.id); setLibrary(""); }} className="block w-full rounded-lg px-2 py-2 text-left hover:bg-slate-700"><span className="block truncate text-xs">{item.title}</span><span className="block truncate text-[10px] text-slate-400">{item.url}</span></button>)}
      {library === "history" && !historyItems.length && <p className="p-2 text-xs text-slate-500">No browsing history yet.</p>}
      {library === "bookmarks" && !bookmarks.length && <p className="p-2 text-xs text-slate-500">No bookmarks yet.</p>}
      {library === "closed" && !closedItems.length && <p className="p-2 text-xs text-slate-500">No recently closed tabs.</p>}
    </div>}
  </main>;
}

function SidebarSurface() {
  return <Assistant />;
}

export default function App() {
  const surface = new URLSearchParams(window.location.search).get("surface");
  return surface === "chrome" ? <ChromeSurface /> : <SidebarSurface />;
}
