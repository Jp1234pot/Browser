import { FormEvent, useEffect, useMemo, useState } from "react";
import type { ChatGPTMcpStatus, McpServerState, McpTransportKind } from "@browser/shared";

const initial = { name: "", transport: "stdio" as McpTransportKind, command: "", args: "", cwd: "", env: "", url: "", bearerTokenEnv: "", headers: "" };
function safeMcpPreview(value: unknown, key = "", depth = 0): unknown {
  if (/(token|secret|password|api[-_]?key|authorization|cookie|credential|session)/i.test(key)) return "[redacted]";
  if (key === "dataUrl") return "[image omitted]";
  if (typeof value === "string") {
    let safe = value.replace(/Bearer\s+\S+/gi, "Bearer [redacted]").replace(/((?:token|secret|password|api[-_]?key|authorization|cookie)\s*[:=]\s*)[^\s,;]+/gi, "$1[redacted]");
    if (/(url|uri|href|endpoint)/i.test(key)) try {
      const url = new URL(safe);
      url.username = ""; url.password = "";
      for (const name of [...url.searchParams.keys()]) if (/(token|secret|password|key|auth|session|code)/i.test(name)) url.searchParams.set(name, "[redacted]");
      safe = url.toString();
    } catch { /* Not an absolute URL. */ }
    return safe.length > 1200 ? safe.slice(0, 1200) + "…[truncated]" : safe;
  }
  if (value == null || typeof value === "number" || typeof value === "boolean") return value;
  if (depth >= 4) return "[nested value omitted]";
  if (Array.isArray(value)) return value.slice(0, 16).map(item => safeMcpPreview(item, key, depth + 1));
  if (typeof value === "object") {
    const entries: [string, unknown][] = Object.entries(value as Record<string, unknown>).slice(0, 32).map(([name, item]): [string, unknown] => [name, safeMcpPreview(item, name, depth + 1)]);
    return Object.fromEntries(entries);
  }
  return String(value).slice(0, 1200);
}
export default function McpManager({ onToolResult }: { onToolResult?: (requestId: string, result: unknown, error?: string) => void }) {
  const [servers, setServers] = useState<McpServerState[]>([]);
  const [form, setForm] = useState(initial);
  const [selected, setSelected] = useState("");
  const [toolName, setToolName] = useState("");
  const [args, setArgs] = useState("{}");
  const [result, setResult] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [activeRequest, setActiveRequest] = useState("");
  const [chatgptStatus, setChatgptStatus] = useState<ChatGPTMcpStatus | null>(null);
  const [chatgptBusy, setChatgptBusy] = useState(false);
  const current = servers.find(server => server.id === selected) ?? servers[0];
  const tools = useMemo(() => current?.primitives.filter(item => item.kind === "tool" && item.enabled === true) ?? [], [current]);
  useEffect(() => {
    void window.browser.mcp.list().then(setServers).catch(reason => setError(String(reason)));
    void window.browser.chatgpt.status().then(setChatgptStatus).catch(reason => setError(String(reason)));
    return window.browser.mcp.onChanged(setServers);
  }, []);
  useEffect(() => { setToolName(tools[0]?.name ?? ""); }, [current?.id, tools.length]);
  async function toggleChatGPT() {
    setChatgptBusy(true); setError("");
    try { setChatgptStatus(await (chatgptStatus?.running ? window.browser.chatgpt.stop() : window.browser.chatgpt.start())); }
    catch (reason) { setError(String(reason)); }
    finally { setChatgptBusy(false); }
  }
  async function run(action: () => Promise<McpServerState[]>) {
    setBusy(true); setError("");
    try { setServers(await action()); } catch (reason) { setError(String(reason)); }
    finally { setBusy(false); }
  }
  async function add(event: FormEvent) {
    event.preventDefault();
    try {
      const env = form.env.trim() ? JSON.parse(form.env) as Record<string, string> : {};
      const config = form.transport === "stdio"
        ? { name: form.name, transport: "stdio" as const, enabled: true, command: form.command, args: form.args.split(/\s+/).filter(Boolean), cwd: form.cwd || undefined, env }
        : { name: form.name, transport: "http" as const, enabled: true, url: form.url, bearerTokenEnv: form.bearerTokenEnv || undefined, headers: form.headers.trim() ? JSON.parse(form.headers) as Record<string, string> : undefined };
      await run(() => window.browser.mcp.add(config));
      setForm(initial);
    } catch (reason) { setError(String(reason)); }
  }
  async function test(event: FormEvent) {
    event.preventDefault();
    if (!current) return;
    const requestId = crypto.randomUUID();
    setActiveRequest(requestId); setBusy(true); setError(""); setResult("");
    try {
      const response = await window.browser.mcp.callTool(current.id, toolName, JSON.parse(args), requestId);
      const preview = JSON.stringify(safeMcpPreview(response), null, 2) ?? "[result unavailable]";
      setResult(preview.slice(0, 12000));
      onToolResult?.(requestId, response.result);
    } catch (reason) {
      const message = String(safeMcpPreview(String(reason)));
      setError(message);
      onToolResult?.(requestId, undefined, message);
    }
    finally { setBusy(false); setActiveRequest(""); }
  }
  return <section className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto">
    <div className="flex items-center justify-between"><h2 className="text-sm font-semibold">MCP MANAGER</h2><span className="text-xs text-slate-400">{servers.length} servers</span></div>
    <article className="space-y-2 rounded-xl border border-indigo-700/50 bg-indigo-950/20 p-3">
      <div className="flex items-center justify-between gap-2"><h3 className="text-sm font-semibold">ChatGPT integration</h3><span className="text-[10px] text-slate-400">{chatgptStatus?.running ? "Local bridge running" : "Stopped"}</span></div>
      <p className="text-[11px] leading-4 text-slate-400">Exposes Browser research and isolated automation through MCP Apps. The endpoint binds to 127.0.0.1 only and rejects public hosts, DNS-rebinding hosts and untrusted browser origins.</p>
      {chatgptStatus?.url && <code className="block break-all rounded bg-black/30 p-2 text-[10px]">{chatgptStatus.url}</code>}
      <button type="button" disabled={chatgptBusy} onClick={() => void toggleChatGPT()} className="w-full rounded-lg bg-indigo-500 px-3 py-2 text-xs disabled:opacity-50">{chatgptBusy ? "Working…" : chatgptStatus?.running ? "Stop local bridge" : "Start local bridge"}</button>
      <p className="text-[10px] leading-4 text-amber-200">{chatgptStatus?.warning ?? "ChatGPT cannot reach loopback directly. Use its Secure MCP Tunnel (if available), not a public tunnel. Other remote hosting needs authenticated HTTPS."}</p>
    </article>
    <form onSubmit={add} className="space-y-2 rounded-xl border border-slate-700 bg-slate-800/70 p-3">
      <p className="text-xs font-medium">Add server</p>
      <input required value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} placeholder="Server name" className="field" />
      <select value={form.transport} onChange={e => setForm({ ...form, transport: e.target.value as McpTransportKind })} className="field">
        <option value="stdio">Local process · stdio</option><option value="http">Streamable HTTP</option>
      </select>
      {form.transport === "stdio" ? <>
        <input required value={form.command} onChange={e => setForm({ ...form, command: e.target.value })} placeholder="Command, e.g. npx" className="field" />
        <input value={form.args} onChange={e => setForm({ ...form, args: e.target.value })} placeholder="Arguments (space separated)" className="field" />
        <input value={form.cwd} onChange={e => setForm({ ...form, cwd: e.target.value })} placeholder="Working directory (optional)" className="field" />
        <textarea value={form.env} onChange={e => setForm({ ...form, env: e.target.value })} placeholder='Environment JSON, e.g. {"MODE":"local","API_TOKEN":"$ENV:MY_TOKEN"}' className="field min-h-16" />
      </> : <>
        <input required type="url" value={form.url} onChange={e => setForm({ ...form, url: e.target.value })} placeholder="https://host.example/mcp" className="field" />
        <input value={form.bearerTokenEnv} onChange={e => setForm({ ...form, bearerTokenEnv: e.target.value })} placeholder="Bearer token env variable" className="field" />
        <textarea value={form.headers} onChange={e => setForm({ ...form, headers: e.target.value })} placeholder='Additional headers JSON, e.g. {"X-API-Key":"$ENV:MY_MCP_KEY"}' className="field min-h-16" />
      </>}
      <button disabled={busy} className="w-full rounded-lg bg-indigo-500 px-3 py-2 text-sm disabled:opacity-50">Add server</button>
      <p className="text-[11px] leading-4 text-slate-500">stdio launches a local process with your user permissions. Add only servers you trust. Use $ENV:NAME references for secret values. Raw secrets in sensitive fields are rejected.</p>
    </form>
    {error && <p className="whitespace-pre-wrap break-words rounded-lg bg-red-950/50 p-2 text-xs text-red-300">{error}</p>}
    <div className="space-y-2">
      {servers.map(server => <article key={server.id} className="rounded-xl border border-slate-700 bg-slate-800/60 p-3">
        <div className="flex items-center gap-2">
          <button onClick={() => setSelected(server.id)} className="min-w-0 flex-1 text-left"><span className="block truncate text-sm font-medium">{server.name}</span><span className="text-xs text-slate-400">{server.transport} · {server.status}</span></button>
          <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={server.enabled} onChange={e => void run(() => window.browser.mcp.setEnabled(server.id, e.target.checked))} />On</label>
          <button onClick={() => void run(() => window.browser.mcp.reconnect(server.id))} className="text-xs text-indigo-300">↻</button>
          <button onClick={() => void run(() => window.browser.mcp.remove(server.id))} className="text-xs text-red-300">×</button>
        </div>
        {server.error && <p className="mt-1 break-words text-xs text-red-300">{server.error}</p>}
      </article>)}
      {!servers.length && <p className="text-xs text-slate-500">No MCP servers configured.</p>}
    </div>
    {current && <div className="space-y-3 rounded-xl border border-slate-700 p-3">
      <div><h3 className="text-sm font-semibold">{current.name} · primitives</h3><p className="text-xs text-slate-400">{current.serverInfo?.name ?? "Server metadata unavailable"} {current.serverInfo?.version ?? ""}</p></div>
      <p className="text-[11px] leading-4 text-amber-200">External tools are disabled by default. Enable each tool individually before the assistant can see or invoke it. Every call is checked again in the Electron main process. Optional domain rules use comma-separated BROWSER_MCP_DOMAIN_ALLOWLIST and BROWSER_MCP_DOMAIN_DENYLIST environment variables; denylist matches block execution.</p>
      {current.primitives.map(item => <details key={item.id} className="rounded-lg bg-slate-800 p-2">
        <summary className="cursor-pointer text-xs"><span className="text-indigo-300">{item.kind}</span> · {item.name}</summary>
        {item.kind === "tool" && <label className="mt-2 flex items-center gap-2 text-xs"><input type="checkbox" checked={item.enabled === true} disabled={busy || current.status !== "connected"} onChange={event => void run(() => window.browser.mcp.setToolEnabled(current.id, item.name, event.target.checked))} />Allow assistant to use this tool</label>}
        {item.description && <p className="mt-2 text-xs text-slate-400">{item.description}</p>}
        <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-all text-[10px] text-slate-300">{JSON.stringify(item.inputSchema ?? { uri: item.uri }, null, 2)}</pre>
      </details>)}
      {tools.length > 0 && <form onSubmit={test} className="space-y-2 border-t border-slate-700 pt-3">
        <h4 className="text-xs font-semibold">Manual tool test</h4>
        <select value={toolName} onChange={e => setToolName(e.target.value)} className="field">{tools.map(tool => <option key={tool.id} value={tool.name}>{tool.name}</option>)}</select>
        <textarea value={args} onChange={e => setArgs(e.target.value)} className="field min-h-24 font-mono" spellCheck={false} />
        <div className="flex gap-2"><button disabled={busy || current.status !== "connected"} className="flex-1 rounded-lg bg-slate-700 px-3 py-2 text-xs disabled:opacity-50">Run tool</button>{activeRequest && <button type="button" onClick={() => void window.browser.mcp.cancelToolCall(activeRequest)} className="rounded-lg bg-red-900/70 px-3 py-2 text-xs">Cancel</button>}</div>
        {result && <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-black/30 p-2 text-[10px]">{result}</pre>}
      </form>}
    </div>}
  </section>;
}
