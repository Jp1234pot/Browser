import { FormEvent, useEffect, useRef, useState } from "react";
import type { AgentEvent, AgentMutationEvidence, AgentToolCall, LlmConfig, LlmProvider, McpApprovalDecision, McpApprovalRequest, McpServerStatus, McpToolSummary } from "@browser/shared";
import McpManager from "./McpManager";

type TimelineItem = {
  id: string; kind: "user" | "assistant" | "tool" | "approval" | "question" | "notice";
  text?: string; call?: AgentToolCall; domain?: string; targetUrl?: string; result?: string;
  status?: "pending-approval" | "denied" | "running" | "completed" | "error" | string; mutationEvidence?: AgentMutationEvidence; mutationCaptureError?: string; questionId?: string; question?: string; error?: string; durationMs?: number; approvalId?: string; approvalRequest?: McpApprovalRequest; serverName?: string; pending?: boolean;
};
function safeRendererValue(value: unknown, key = "", depth = 0): unknown {
  if (/(token|secret|password|api[-_]?key|authorization|cookie|credential|session)/i.test(key)) return "[redacted]";
  if (typeof value === "string") {
    let safe = value;
    if (/(url|uri|href|endpoint)/i.test(key)) try {
      const url = new URL(value);
      url.username = ""; url.password = "";
      for (const name of [...url.searchParams.keys()]) if (/(token|secret|password|key|auth|session|code)/i.test(name)) url.searchParams.set(name, "[redacted]");
      safe = url.toString();
    } catch { /* Not an absolute URL. */ }
    const limit = /(snapshot|accessibility|accessible|aria|dom|tree)/i.test(key) ? 1800 : 1200;
    return safe.length > limit ? safe.slice(0, limit) + "…[truncated]" : safe;
  }
  if (value == null || typeof value === "number" || typeof value === "boolean") return value;
  if (depth >= 4) return "[nested value omitted]";
  if (Array.isArray(value)) return value.slice(0, 16).map(item => safeRendererValue(item, key, depth + 1)).concat(value.length > 16 ? ["…[items omitted]"] : []);
  if (typeof value === "object") {
    const entries: [string, unknown][] = Object.entries(value as Record<string, unknown>).slice(0, 32).map(([childKey, child]): [string, unknown] =>
      [childKey, childKey === "dataUrl" ? "[image omitted]" : safeRendererValue(child, childKey, depth + 1)]);
    if (Object.keys(value as object).length > 32) entries.push(["…", "[fields omitted]"]);
    return Object.fromEntries(entries);
  }
  return String(value).slice(0, 1200);
}
const pretty = (value: unknown) => {
  try {
    const parsed = typeof value === "string" ? JSON.parse(value) : value;
    const safe = JSON.stringify(safeRendererValue(parsed), null, 2) ?? String(parsed);
    return safe.length > 12000 ? safe.slice(0, 12000) + "\n…[output truncated]" : safe;
  } catch {
    const raw = (typeof value === "string" ? value : String(value))
      .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
      .replace(/((?:token|secret|password|api[-_]?key|authorization|cookie)\s*[:=]\s*)[^\s,;]+/gi, "$1[redacted]");
    return raw.slice(0, 6000) + (raw.length > 6000 ? "\n…[output truncated]" : "");
  }
};

function ToolCard({ item, onApprove }: { item: TimelineItem; onApprove: (item: TimelineItem, decision: "once" | "allow" | "deny") => void }) {
  const [expanded, setExpanded] = useState(false);
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 250); return () => clearInterval(timer); }, []);
  const approval = item.approvalRequest;
  const expired = Boolean(approval && now >= approval.expiresAt);
  return <article className="rounded-xl border border-slate-700 bg-slate-800/80 p-3 text-xs">
    <div className="flex items-center justify-between gap-2">
      <span className="min-w-0 break-all font-semibold text-indigo-300">{item.call?.name ?? (approval ? approval.serverId + ":" + approval.toolName : "Tool call")}</span>
      <span className={item.status === "error" || item.status === "denied" ? "shrink-0 text-red-300" : "shrink-0 text-slate-400"}>{item.status ?? "running"}</span>
    </div>
    {approval && <div className="mt-3 space-y-2 rounded-lg border border-amber-700/60 bg-amber-950/20 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-semibold">Approval required</span>
        <span className="rounded-full border border-amber-600/60 px-2 py-0.5 text-[10px] uppercase tracking-wide text-amber-200">{approval.risk}</span>
      </div>
      <p className="break-all text-[10px] text-slate-400">Server ID: {approval.serverId}{item.serverName ? " · " + item.serverName : ""}</p>
      <p className="break-all font-medium text-slate-200">{approval.serverId}:{approval.toolName}</p>
      {approval.targetOrigin && <p className="break-all text-[10px] text-slate-300">Origin: {approval.targetOrigin}</p>}
      {approval.targetUrl && <p className="break-all text-[10px] text-slate-400">URL: {approval.targetUrl}</p>}
      <p className="text-amber-100">{approval.reason}</p>
      <details>
        <summary className="cursor-pointer text-slate-400">Redacted arguments preview</summary>
        <pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-black/30 p-2 text-[10px]">{approval.argumentsPreview}</pre>
      </details>
      {item.pending && <div className="space-y-2">
        <div className="flex items-center justify-between"><span className={expired ? "font-semibold text-red-300" : "text-amber-200"}>{expired ? "Approval expired" : "Expires in " + Math.ceil((approval.expiresAt - now) / 1000) + "s"}</span><span className="text-[10px] text-slate-500">Main-process approval</span></div>
        <div className="flex flex-wrap gap-2">
          <button disabled={expired} onClick={() => onApprove(item, "once")} className="rounded-lg bg-indigo-500 px-3 py-2 disabled:opacity-40">Allow once</button>
          {approval.allowSession && <button disabled={expired} onClick={() => onApprove(item, "allow")} className="rounded-lg border border-emerald-700 px-3 py-2 text-emerald-300 disabled:opacity-40">Allow for origin this session</button>}
          <button disabled={expired} onClick={() => onApprove(item, "deny")} className="rounded-lg border border-red-900 px-3 py-2 text-red-300 disabled:opacity-40">Cancel / deny</button>
        </div>
      </div>}
    </div>}
    {!approval && item.domain && <p className="mt-1 break-all text-[10px] text-slate-500">{item.domain}</p>}
    {!approval && item.call && <details className="mt-2">
      <summary className="cursor-pointer text-slate-400">Arguments</summary>
      <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-black/30 p-2 text-[10px]">{pretty(item.call.arguments)}</pre>
    </details>}
    {item.result && <div className="mt-2">
      <button onClick={() => setExpanded(value => !value)} className="text-slate-400">{expanded ? "Hide output" : "Show output"}</button>
      {expanded && <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-black/30 p-2 text-[10px]">{item.result}</pre>}
    </div>}
    {item.mutationEvidence && <details className="mt-2 rounded-lg border border-sky-900/70 bg-sky-950/20 p-2">
      <summary className="cursor-pointer font-medium text-sky-200">Observed browser changes</summary>
      <div className="mt-2 space-y-1 text-[10px] text-slate-300">
        <p>URL: {item.mutationEvidence.urlChanged ? "changed" : "unchanged"}</p>
        <p>Title: {item.mutationEvidence.titleChanged ? "changed" : "unchanged"}</p>
        <p>DOM: {item.mutationEvidence.domChanged ? "changed" : "unchanged"} · Elements: {item.mutationEvidence.elementsBefore} → {item.mutationEvidence.elementsAfter}</p>
        {item.mutationEvidence.domTruncated && <p className="text-amber-300">DOM fingerprint used a truncated document snapshot.</p>}
        {item.mutationEvidence.storageChanges.map((change, index) => <p key={"s" + index}>Storage {change.change}: {change.area}.{change.key}</p>)}
        {item.mutationEvidence.cookieChanges.map((change, index) => <p key={"c" + index}>Cookie {change.change}: {change.cookie}</p>)}
        {item.mutationEvidence.formChanges.map((change, index) => <p key={"f" + index}>Form {change.change}: {change.field}{change.sensitive ? " (value hidden)" : ""}</p>)}
        {!item.mutationEvidence.urlChanged && !item.mutationEvidence.domChanged && !item.mutationEvidence.storageChanges.length && !item.mutationEvidence.cookieChanges.length && !item.mutationEvidence.formChanges.length && <p>No observable browser-state change detected.</p>}
      </div>
    </details>}
    {item.mutationCaptureError && <p className="mt-2 text-[10px] text-amber-300">Mutation evidence incomplete: {item.mutationCaptureError}</p>}
    {item.error && <p className="mt-2 break-words text-red-300">{item.error}</p>}
  </article>;
}
function HumanQuestionCard({ item, onAnswer }: { item: TimelineItem; onAnswer: (item: TimelineItem, answer: string) => Promise<void> }) {
  const [answer, setAnswer] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!answer.trim() || busy || !item.pending) return;
    setBusy(true);
    try { await onAnswer(item, answer.trim()); setAnswer(""); }
    finally { setBusy(false); }
  }
  return <article className="rounded-xl border border-sky-700/60 bg-sky-950/20 p-3 text-xs">
    <div className="mb-2 flex items-center justify-between gap-2"><span className="font-semibold text-sky-200">Agent needs your input</span><span className="text-[10px] text-slate-400">{item.pending ? "Waiting for you" : item.status ?? "Answered"}</span></div>
    <p className="whitespace-pre-wrap break-words text-slate-100">{item.question}</p>
    {item.pending ? <form onSubmit={submit} className="mt-3 space-y-2"><textarea value={answer} onChange={event => setAnswer(event.target.value)} maxLength={8000} rows={3} placeholder="Type your answer…" className="w-full resize-y rounded-lg border border-slate-700 bg-slate-900 p-2 text-xs outline-none focus:border-sky-500" /><button disabled={!answer.trim() || busy} className="rounded-lg bg-sky-600 px-3 py-2 text-xs disabled:opacity-40">{busy ? "Sending…" : "Send answer"}</button></form> : <p className="mt-2 text-[10px] text-slate-400">{item.error ?? "Your answer was sent. The agent is continuing."}</p>}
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
  const [serverStatuses, setServerStatuses] = useState<McpServerStatus[]>([]);
  const [toolCatalog, setToolCatalog] = useState<McpToolSummary[]>([]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const assistantId = useRef("");
  useEffect(() => {
    const unsubscribe = window.browser.agent.onEvent((event: AgentEvent) => {
      if (event.type === "token") {
        setItems(current => current.map(item => item.id === assistantId.current ? { ...item, text: (item.text ?? "") + event.text } : item));
      } else if (event.type === "status") setProgress(event.message);
      else if (event.type === "tool-start") {
        setProgress("Using " + event.call.name);
        setItems(current => [...current, { id: event.call.id, kind: "tool", call: safeRendererValue(event.call) as AgentToolCall, domain: event.domain, status: "running" }]);
      } else if (event.type === "approval") {
        setItems(current => [...current, { id: event.approvalId, kind: "approval", call: event.call, domain: event.domain, text: event.reason, approvalId: event.approvalId, approvalRequest: event.request, pending: true }]);
      } else if (event.type === "human-question") {
        setItems(current => {
          const index = current.findIndex(item => item.id === event.callId);
          const question = { kind: "question" as const, questionId: event.questionId, question: event.question, status: "waiting", pending: true };
          return index < 0 ? [...current, { id: event.callId, ...question }] : current.map((item, i) => i === index ? { ...item, ...question } : item);
        });
        setProgress("Waiting for your answer…");
      } else if (event.type === "tool-result") {
        setItems(current => current.map(item => item.id === event.callId ? { ...item, status: event.error ? (String(event.error).includes("MCP_APPROVAL_DENIED") ? "denied" : "error") : "completed", pending: false, result: pretty(event.result), error: event.error ? pretty(event.error) : undefined, durationMs: event.durationMs, mutationEvidence: event.mutationEvidence, mutationCaptureError: event.mutationCaptureError } : item));
      } else if (event.type === "done") {
        setRunning(false); setProgress("");
      } else if (event.type === "error") {
        setItems(current => [...current, { id: crypto.randomUUID(), kind: "notice", text: event.message, error: event.message }]);
        setRunning(false); setProgress("");
      }
    });
    return unsubscribe;
  }, []);
  useEffect(() => {
    let active = true;
    const refresh = async () => {
      try {
        const [statuses, tools] = await Promise.all([window.browser.mcp.serverStatus(), window.browser.mcp.listTools()]);
        if (active) { setServerStatuses(statuses); setToolCatalog(tools); }
      } catch { /* MCP panel reports connection errors separately. */ }
    };
    void refresh();
    const changed = window.browser.mcp.onChanged(() => { void refresh(); });
    const approvals = window.browser.mcp.onApprovalRequest((request: McpApprovalRequest) => {
      const itemId = request.callId ?? request.approvalId;
      setItems(current => {
        const index = current.findIndex(item => item.id === itemId);
        if (index < 0) return [...current, { id: itemId, kind: "tool", status: "pending-approval", approvalRequest: request, pending: true }];
        return current.map((item, i) => i === index ? { ...item, status: "pending-approval", approvalRequest: request, pending: true } : item);
      });
      void window.browser.mcp.serverStatus().then(statuses => {
        if (!active) return;
        setServerStatuses(statuses);
        const serverName = statuses.find(server => server.id === request.serverId)?.name;
        if (serverName) setItems(current => current.map(item => item.id === itemId && item.approvalRequest?.approvalId === request.approvalId ? { ...item, serverName } : item));
      }).catch(() => undefined);
    });
    return () => { active = false; changed(); approvals(); };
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
  async function answerHuman(item: TimelineItem, answer: string) {
    if (!item.questionId) return;
    setItems(current => current.map(value => value.id === item.id ? { ...value, pending: false, status: "running" } : value));
    try { await window.browser.agent.answerHuman(item.questionId, answer); }
    catch (error) { setItems(current => current.map(value => value.id === item.id ? { ...value, pending: false, status: "error", error: String(error) } : value)); }
  }
  async function approve(item: TimelineItem, decision: McpApprovalDecision) {
    if (item.approvalRequest) {
      setItems(current => current.map(value => value.id === item.id ? { ...value, pending: false, status: decision === "deny" ? "denied" : "running" } : value));
      try {
        if (item.approvalRequest.serverId === "chatgpt") await window.browser.chatgpt.resolveApproval(item.approvalRequest.approvalId, decision === "deny" ? "deny" : "allow");
        else await window.browser.mcp.resolveApproval(item.approvalRequest.approvalId, decision);
      }
      catch (error) { setItems(current => current.map(value => value.id === item.id ? { ...value, status: "error", error: String(error) } : value)); }
      return;
    }
    if (!item.approvalId) return;
    setItems(current => current.map(value => value.id === item.id ? { ...value, pending: false, status: decision === "deny" ? "denied" : "running" } : value));
    await window.browser.agent.approve(item.approvalId, decision);
  }
  function manualToolResult(requestId: string, result: unknown, error?: string) {
    setItems(current => current.map(item => item.id === requestId ? {
      ...item,
      status: error ? (error.includes("MCP_APPROVAL_DENIED") ? "denied" : "error") : "completed",
      pending: false,
      result: error ? undefined : pretty(result),
      error: error ? pretty(error) : undefined
    } : item));
  }
  async function replayLast() {
    if (!sessionId || running) return;
    const id = crypto.randomUUID();
    assistantId.current = id;
    setItems([{ id: crypto.randomUUID(), kind: "notice", text: "Replaying the last encrypted recording. No live tools or model calls will run." }, { id, kind: "assistant", text: "" }]);
    setRunning(true);
    setProgress("Loading replay…");
    try {
      const result = await window.browser.agent.replayLast(sessionId);
      if (result.userMessage) setItems(current => [{ id: crypto.randomUUID(), kind: "user", text: result.userMessage }, ...current]);
      if (result.truncated) setItems(current => [...current, { id: crypto.randomUUID(), kind: "notice", text: "The recording reached its storage limit and may omit later events." }]);
    } catch (error) {
      const message = String(error);
      setItems(current => [...current, { id: crypto.randomUUID(), kind: "notice", text: message, error: message }]);
      setRunning(false);
      setProgress("");
    }
  }
  function newChat() {
    if (running && sessionId) void window.browser.agent.cancel(sessionId);
    setSessionId(""); setItems([]); setProgress(""); setRunning(false);
  }
  return <aside className="flex h-full min-h-0 flex-col bg-slate-900 p-3 text-slate-100">
    <header className="mb-3 flex items-center justify-between gap-2">
      <div><h1 className="text-sm font-semibold tracking-wide">BROWSER ASSISTANT</h1><p className="text-[10px] text-slate-500">Agent · {serverStatuses.filter(server => server.status === "connected").length} MCP connected · {toolCatalog.length} tools</p></div>
      <div className="flex gap-1"><button disabled={!sessionId || running} onClick={() => void replayLast()} className="rounded-lg px-2 py-1.5 text-xs hover:bg-slate-800 disabled:opacity-30" title="Replay the last encrypted run without executing tools">Replay</button><button onClick={() => setSettings(value => !value)} className="rounded-lg px-2 py-1.5 text-xs hover:bg-slate-800">Settings</button><button onClick={newChat} className="rounded-lg px-2 py-1.5 text-xs hover:bg-slate-800">New chat</button></div>
    </header>
    {settings && <div className="mb-3"><Settings close={() => setSettings(false)} /></div>}
    <div ref={scrollRef} className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
      {!items.length && <div className="mt-8 rounded-2xl border border-slate-800 bg-slate-800/40 p-4">
        <p className="text-sm font-medium">What should we work on?</p>
        <p className="mt-2 text-xs leading-5 text-slate-400">I can inspect the active page, navigate, interact with elements, and use connected MCP tools. Actions that can change state require your approval.</p>
      </div>}
      {items.map(item => item.kind === "question"
        ? <HumanQuestionCard key={item.id} item={item} onAnswer={answerHuman} />
        : item.kind === "tool" || item.kind === "approval"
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
      {running ? <button type="button" onClick={() => sessionId && void window.browser.agent.cancel(sessionId)} className="rounded-lg bg-red-900/70 px-3 py-2 text-xs" title="Cancel the agent run and its active MCP tool call">Stop run</button> : <button disabled={!input.trim()} className="rounded-lg bg-indigo-500 px-3 py-2 text-xs disabled:opacity-40">Send</button>}
    </form>
    <details className="mt-3 shrink-0 rounded-xl border border-slate-800 bg-slate-800/40 p-2">
      <summary className="cursor-pointer text-xs font-medium text-slate-300">MCP servers and tools</summary>
      <div className="mt-3 max-h-72 overflow-y-auto"><McpManager onToolResult={manualToolResult} /></div>
    </details>
  </aside>;
}
