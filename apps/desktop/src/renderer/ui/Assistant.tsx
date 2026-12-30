import { FormEvent, useEffect, useRef, useState } from "react";
import type { AgentEvent, AgentToolCall, LlmConfig, LlmProvider } from "@browser/shared";
import McpManager from "./McpManager";

type TimelineItem = {
  id: string; kind: "user" | "assistant" | "tool" | "approval" | "notice";
  text?: string; call?: AgentToolCall; domain?: string; targetUrl?: string; result?: string;
  status?: string; error?: string; durationMs?: number; approvalId?: string; mcpApprovalId?: string; mcpToolName?: string; allowSession?: boolean; pending?: boolean;
};
const pretty = (value: unknown) => {
  if (typeof value === "string") return value;
  try { return JSON.stringify(value, null, 2); } catch { return String(value); }
};
function ToolCard({ item, onApprove }: { item: TimelineItem; onApprove: (item: TimelineItem, decision: "once" | "allow" | "deny") => void }) {
  const [expanded, setExpanded] = useState(false);
  let imageSrc = "";
  try { const parsed = JSON.parse(item.result ?? ""); if (typeof parsed.dataUrl === "string") imageSrc = parsed.dataUrl; } catch { /* Plain text tool output. */ }
  return <article className="rounded-xl border border-slate-700 bg-slate-800/80 p-3 text-xs">
    <div className="flex items-center justify-between gap-2">
      <span className="font-semibold text-indigo-300">{item.kind === "approval" ? "Approval required" : item.call?.name ?? item.mcpToolName}</span>
      <span className={item.error ? "text-red-300" : "text-slate-400"}>{item.status || (item.pending ? "Waiting" : item.durationMs != null ? item.durationMs + " ms" : "Tool call")}</span>
    </div>
    {item.domain && <p className="mt-1 break-all text-[10px] text-slate-500">{item.domain}</p>}
    {item.targetUrl && <p className="mt-1 break-all text-[10px] text-slate-400">{item.targetUrl}</p>}
    {item.call && <details className="mt-2">
      <summary className="cursor-pointer text-slate-400">Arguments</summary>
      <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-black/30 p-2 text-[10px]">{pretty(item.call.arguments)}</pre>
    </details>}
    {item.kind === "approval" && item.pending && <div className="mt-3 space-y-2">
      <p className="text-amber-200">{item.text}</p>
      <div className="flex flex-wrap gap-2">
        <button onClick={() => onApprove(item, "once")} className="rounded-lg bg-indigo-500 px-3 py-2">Allow once</button>
        {item.mcpApprovalId && item.allowSession && <button onClick={() => onApprove(item, "allow")} className="rounded-lg border border-emerald-700 px-3 py-2 text-emerald-300">Allow for this origin for session</button>}
        {!item.mcpApprovalId && <button onClick={() => onApprove(item, "allow")} className="rounded-lg border border-emerald-700 px-3 py-2 text-emerald-300">Allow this exact call this session</button>}
        <button onClick={() => onApprove(item, "deny")} className="rounded-lg border border-red-900 px-3 py-2 text-red-300">Deny</button>
      </div>
    </div>}
    {item.result && <div className="mt-2">
      <button onClick={() => setExpanded(value => !value)} className="text-slate-400">{expanded ? "Hide output" : "Show output"}</button>
      {expanded && imageSrc && <img src={imageSrc} alt="Browser viewport screenshot" className="mt-2 max-h-64 w-full rounded-lg object-contain" />}
      {expanded && <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-black/30 p-2 text-[10px]">{imageSrc ? "Viewport screenshot captured." : item.result}</pre>}
    </div>}
    {item.error && <p className="mt-2 break-words text-red-300">{item.error}</p>}
  </article>;
}
function Settings({ close }: { close: () => void }) {
  const [provider, setProvider] = useState<LlmProvider>("openai-compatible");
  const [baseUrl, setBaseUrl] = useState("https://api.openai.com/v1");
  const [model, setModel] = useState("gpt-4.1-mini");
  const [apiKey, setApiKey] = useState("");
  const [configured, setConfigured] = useState(false);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void window.browser.agent.getConfig().then(config => {
      if (!config) return;
      setProvider(config.provider); setBaseUrl(config.baseUrl); setModel(config.model); setConfigured(config.configured);
    }).catch(error => setMessage(String(error)));
  }, []);
  async function save(event: FormEvent) {
    event.preventDefault(); setBusy(true); setMessage("");
    try {
      await window.browser.agent.saveConfig({ provider, baseUrl, model, apiKey } as LlmConfig);
      setApiKey(""); setConfigured(true); setMessage("Provider settings saved with OS-encrypted credentials.");
    } catch (error) { setMessage(String(error)); }
    finally { setBusy(false); }
  }
  return <form onSubmit={save} className="space-y-2 rounded-xl border border-slate-700 bg-slate-800 p-3">
    <div className="flex items-center justify-between"><h3 className="text-xs font-semibold">Model provider</h3><button type="button" onClick={close} className="text-slate-400">Close</button></div>
    <select value={provider} onChange={event => {
      const next = event.target.value as LlmProvider;
      setProvider(next); setBaseUrl(next === "anthropic" ? "https://api.anthropic.com" : "https://api.openai.com/v1");
      setModel(next === "anthropic" ? "claude-sonnet-4-20250514" : "gpt-4.1-mini");
    }} className="field">
      <option value="openai-compatible">OpenAI-compatible</option><option value="anthropic">Anthropic Messages API</option>
    </select>
    <input value={baseUrl} onChange={event => setBaseUrl(event.target.value)} placeholder="API base URL" className="field" required />
    <input value={model} onChange={event => setModel(event.target.value)} placeholder="Model ID" className="field" required />
    <input value={apiKey} onChange={event => setApiKey(event.target.value)} type="password" placeholder={configured ? "Saved securely. Enter a new key to replace." : "API key"} className="field" required={!configured} />
    <button disabled={busy} className="w-full rounded-lg bg-indigo-500 px-3 py-2 text-xs disabled:opacity-50">{busy ? "Saving…" : "Save provider"}</button>
    {message && <p className="break-words text-[10px] text-slate-400">{message}</p>}
    <p className="text-[10px] leading-4 text-slate-500">Credentials are encrypted using the operating system credential store. They are not written to the MCP config or renderer storage.</p>
  </form>;
}
export default function Assistant() {
  const [items, setItems] = useState<TimelineItem[]>([]);
  const [input, setInput] = useState("");
  const [sessionId, setSessionId] = useState("");
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState("");
  const [settings, setSettings] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const assistantId = useRef("");
  useEffect(() => {
    const unsubscribe = window.browser.agent.onEvent((event: AgentEvent) => {
      if (event.type === "token") {
        setItems(current => current.map(item => item.id === assistantId.current ? { ...item, text: (item.text ?? "") + event.text } : item));
      } else if (event.type === "status") setProgress(event.message);
      else if (event.type === "tool-start") {
        setProgress("Using " + event.call.name);
        setItems(current => [...current, { id: event.call.id, kind: "tool", call: event.call, domain: event.domain, status: "Running" }]);
      } else if (event.type === "approval") {
        setItems(current => [...current, { id: event.approvalId, kind: "approval", call: event.call, domain: event.domain, text: event.reason, approvalId: event.approvalId, pending: true }]);
      } else if (event.type === "mcp-approval") {
        setItems(current => [...current, { id: event.approvalId, kind: "approval", mcpApprovalId: event.approvalId, mcpToolName: event.toolName, domain: event.targetOrigin ?? "MCP server", targetUrl: event.targetUrl, text: event.reason, allowSession: event.allowSession, pending: true }]);
      } else if (event.type === "mcp-approval-ended") {
        setItems(current => current.map(item => item.id === event.approvalId ? { ...item, pending: false, status: event.code === "MCP_APPROVAL_TIMEOUT" ? "Timed out" : "Cancelled", error: event.message } : item));
      } else if (event.type === "tool-result") {
        setItems(current => current.map(item => item.id === event.callId ? { ...item, status: event.error ? "Failed" : "Completed", result: pretty(event.result), error: event.error, durationMs: event.durationMs } : item));
      } else if (event.type === "done") {
        setRunning(false); setProgress("");
      } else if (event.type === "error") {
        setItems(current => [...current, { id: crypto.randomUUID(), kind: "notice", text: event.message, error: event.message }]);
        setRunning(false); setProgress("");
      }
    });
    return unsubscribe;
  }, []);
  useEffect(() => { scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" }); }, [items, progress]);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!input.trim() || running) return;
    const text = input.trim();
    setInput(""); setRunning(true); setProgress("Starting…");
    const id = crypto.randomUUID(); assistantId.current = id;
    setItems(current => [...current, { id: crypto.randomUUID(), kind: "user", text }, { id, kind: "assistant", text: "" }]);
    try { const nextId = await window.browser.agent.send(text, sessionId || undefined); setSessionId(nextId); }
    catch (error) { setItems(current => [...current, { id: crypto.randomUUID(), kind: "notice", error: String(error) }]); setRunning(false); }
  }
  async function approve(item: TimelineItem, decision: "once" | "allow" | "deny") {
    if (!item.approvalId && !item.mcpApprovalId) return;
    setItems(current => current.map(value => value.id === item.id ? { ...value, pending: false, status: decision === "deny" ? "Denied" : decision === "allow" ? "Allowed for this session" : "Approved once" } : value));
    if (item.mcpApprovalId) await window.browser.mcp.approve(item.mcpApprovalId, decision);
    else if (item.approvalId) await window.browser.agent.approve(item.approvalId, decision);
  }
  function newChat() {
    if (running && sessionId) void window.browser.agent.cancel(sessionId);
    setSessionId(""); setItems([]); setProgress(""); setRunning(false);
  }
  return <aside className="flex h-full min-h-0 flex-col bg-slate-900 p-3 text-slate-100">
    <header className="mb-3 flex items-center justify-between gap-2">
      <div><h1 className="text-sm font-semibold tracking-wide">BROWSER ASSISTANT</h1><p className="text-[10px] text-slate-500">Agent · MCP tools are opt-in</p></div>
      <div className="flex gap-1"><button onClick={() => setSettings(value => !value)} className="rounded-lg px-2 py-1.5 text-xs hover:bg-slate-800">Settings</button><button onClick={newChat} className="rounded-lg px-2 py-1.5 text-xs hover:bg-slate-800">New chat</button></div>
    </header>
    {settings && <div className="mb-3"><Settings close={() => setSettings(false)} /></div>}
    <div ref={scrollRef} className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
      {!items.length && <div className="mt-8 rounded-2xl border border-slate-800 bg-slate-800/40 p-4">
        <p className="text-sm font-medium">What should we work on?</p>
        <p className="mt-2 text-xs leading-5 text-slate-400">I can inspect the active page, navigate, interact with elements, and use connected MCP tools. Actions that can change state require your approval.</p>
      </div>}
      {items.map(item => item.kind === "tool" || item.kind === "approval"
        ? <ToolCard key={item.id} item={item} onApprove={approve} />
        : <article key={item.id} className={item.kind === "user" ? "ml-5 rounded-2xl rounded-tr-sm bg-indigo-600/20 p-3 text-sm" : "mr-2 rounded-2xl rounded-tl-sm bg-slate-800/70 p-3 text-sm"}>
            <p className="mb-1 text-[10px] uppercase tracking-wide text-slate-500">{item.kind === "user" ? "You" : item.kind === "assistant" ? "Assistant" : "Notice"}</p>
            <p className="whitespace-pre-wrap break-words text-xs leading-5">{item.text || (item.kind === "assistant" ? " " : "")}</p>
            {item.error && <p className="mt-1 text-xs text-red-300">{item.error}</p>}
          </article>)}
    </div>
    {progress && <p className="py-2 text-[10px] text-indigo-300">{progress}</p>}
    <form onSubmit={submit} className="mt-2 flex items-end gap-2 rounded-xl border border-slate-700 bg-slate-800 p-2">
      <textarea value={input} onChange={event => setInput(event.target.value)} onKeyDown={event => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); void submit(event as unknown as FormEvent); } }} placeholder="Ask about this page or your MCP tools…" rows={2} className="max-h-28 min-h-12 flex-1 resize-y bg-transparent p-2 text-xs outline-none placeholder:text-slate-500" />
      {running ? <button type="button" onClick={() => sessionId && void window.browser.agent.cancel(sessionId)} className="rounded-lg bg-red-900/70 px-3 py-2 text-xs">Stop</button> : <button disabled={!input.trim()} className="rounded-lg bg-indigo-500 px-3 py-2 text-xs disabled:opacity-40">Send</button>}
    </form>
    <details className="mt-3 shrink-0 rounded-xl border border-slate-800 bg-slate-800/40 p-2">
      <summary className="cursor-pointer text-xs font-medium text-slate-300">MCP servers and tools</summary>
      <div className="mt-3 max-h-72 overflow-y-auto"><McpManager /></div>
    </details>
  </aside>;
}
