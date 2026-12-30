import { app, ipcMain } from "electron";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { consumeCapability, hashArguments, issueCapability, validateToolArguments } from "./mcp-security";
import { chmod, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { IPC, McpApprovalRequest, McpPrimitive, McpRiskKind, McpServerConfig, McpServerState, McpServerStatus, McpToolSummary } from "@browser/shared";
import { isMcpToolEnabled, setMcpToolEnabled } from "./store";
import { getActiveBrowserPageUrl } from "./browser-tools";
import { classifyMcpRisk, findDeniedOrigin, matchesDomain, riskRequiresPrompt, withPlaywrightSafetyArgs, isUnsafeMcpIpLiteral } from "./mcp-policy";
import { stopMcpTransport } from "./mcp-lifecycle";
import { buildMcpProcessLaunch, findExecutable } from "./mcp-process";
import { McpEgressBroker } from "./mcp-egress";
import { createPinnedMcpFetch } from "./mcp-http-fetch";
import { registerMcpApprovalResolveHandler } from "./mcp-approval-ipc";

type Transport = StdioClientTransport | StreamableHTTPClientTransport;
type Entry = { config: McpServerConfig; client?: Client; transport?: Transport; egressBroker?: McpEgressBroker; egressBrokerDir?: string; state: McpServerState; generation: number; retry?: NodeJS.Timeout; retries: number; closing: boolean };
const entries = new Map<string, Entry>();
const toolCalls = new Map<string, AbortController>();
const childPids = new Map<string, number>();
function killMcpProxy(pid: number, signal: "SIGTERM" | "SIGKILL") {
  if (process.platform === "win32") {
    execFileSync("taskkill", ["/PID", String(pid), "/T", ...(signal === "SIGKILL" ? ["/F"] : [])], { stdio: "ignore", windowsHide: true });
  } else process.kill(pid, signal);
}
process.on("exit", () => {
  const pids = new Set([...childPids.values(), ...[...entries.values()].map(entry => entry.transport instanceof StdioClientTransport ? entry.transport.pid : null).filter((pid): pid is number => typeof pid === "number")]);
  for (const pid of pids) {
    try {
      if (process.platform === "win32") killMcpProxy(pid, "SIGKILL");
      else killMcpProxy(pid, "SIGTERM");
    } catch {}
  }
});
let configPath = "";
let surfaces: () => Electron.WebContents[] = () => [];
let writes = Promise.resolve();
const CONNECT_TIMEOUT = 15000;
const CALL_TIMEOUT = 60000;
type ApprovalDecision = "once" | "allow" | "deny";
type RiskKind = McpRiskKind;
type PendingMcpApproval = { resolve: (decision: ApprovalDecision) => void; timer: NodeJS.Timeout; signal?: AbortSignal; abort?: () => void };
const pendingApprovals = new Map<string, PendingMcpApproval>();
export class McpToolCallError extends Error {
  constructor(public readonly code: string, message: string) { super(message); this.name = "McpToolCallError"; }
}
function domainRules(key: string) {
  return (process.env[key] ?? "").split(",").map(value => value.trim().toLowerCase()).filter(Boolean);
}
function extractTargets(args: Record<string, unknown>, fallback?: string): string[] {
  const candidates: string[] = [];
  const visit = (value: unknown, key = "", depth = 0) => {
    if (depth > 5 || candidates.length > 40 || value == null) return;
    if (typeof value === "string") {
      if (/url|uri|href|origin|target|address|endpoint|page/i.test(key) || /^https?:\/\//i.test(value)) candidates.push(value);
      else if (/(domain|host)/i.test(key) && /^[a-z0-9.-]+(?::\d+)?$/i.test(value)) candidates.push("https://" + value);
    } else if (Array.isArray(value)) value.slice(0, 40).forEach(item => visit(item, key, depth + 1));
    else if (typeof value === "object") for (const [childKey, child] of Object.entries(value as Record<string, unknown>).slice(0, 80)) visit(child, childKey, depth + 1);
  };
  visit(args);
  const urls = [...new Set(candidates.flatMap(candidate => {
    try { const url = new URL(candidate); return url.protocol === "http:" || url.protocol === "https:" ? [url.toString()] : []; } catch { return []; }
  }))];
  if (urls.length || !fallback) return urls;
  try { const url = new URL(fallback); return url.protocol === "http:" || url.protocol === "https:" ? [url.toString()] : []; } catch { return []; }
}
const classifyRisk = classifyMcpRisk;
function approvalScope(origin: string, risk: RiskKind) { return origin + "|" + risk; }
function safeApprovalValue(value: unknown, key = "", depth = 0): unknown {
  if (/(token|secret|password|api[-_]?key|authorization|cookie|credential|session)/i.test(key)) return "[redacted]";
  if (typeof value === "string") {
    const safe = /(url|uri|href|endpoint)/i.test(key) ? approvalUrl(value) ?? value : value;
    return safe.length > 240 ? safe.slice(0, 240) + "…[truncated]" : safe;
  }
  if (value == null || typeof value === "number" || typeof value === "boolean") return value;
  if (depth >= 4) return "[nested value omitted]";
  if (Array.isArray(value)) return value.slice(0, 8).map(item => safeApprovalValue(item, key, depth + 1)).concat(value.length > 8 ? ["…[items omitted]"] : []);
  if (typeof value === "object") {
    const entries: [string, unknown][] = Object.entries(value as Record<string, unknown>).slice(0, 24).map(([childKey, child]): [string, unknown] => [childKey, safeApprovalValue(child, childKey, depth + 1)]);
    if (Object.keys(value as object).length > 24) entries.push(["…", "[fields omitted]"]);
    return Object.fromEntries(entries);
  }
  return String(value).slice(0, 120);
}
function approvalUrl(value?: string) {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    for (const key of [...url.searchParams.keys()]) if (/(token|secret|password|key|auth|session|code)/i.test(key)) url.searchParams.set(key, "[redacted]");
    url.username = "";
    url.password = "";
    return url.toString().slice(0, 1000);
  } catch { return undefined; }
}
function approvalArguments(args: Record<string, unknown>, config: McpServerConfig) {
  try {
    let value = JSON.stringify(safeApprovalValue(args));
    for (const secret of configSecrets(config)) value = value.split(secret).join("[redacted]");
    return value.length > 4096 ? value.slice(0, 4096) + "…[truncated]" : value;
  } catch { return "[arguments unavailable]"; }
}
function requestMcpApproval(input: { serverId: string; toolName: string; targetUrl?: string; targetOrigin?: string; risk: RiskKind; reason: string; allowSession: boolean; argumentsPreview: string; callId?: string }, signal?: AbortSignal): Promise<ApprovalDecision> {
  const approvalId = randomUUID();
  const request: McpApprovalRequest = { ...input, approvalId, targetUrl: approvalUrl(input.targetUrl), expiresAt: Date.now() + 55000 };
  return new Promise((resolve, reject) => {
    const finish = (decision: ApprovalDecision) => {
      const pending = pendingApprovals.get(approvalId);
      if (!pending) return;
      clearTimeout(pending.timer);
      if (pending.signal && pending.abort) pending.signal.removeEventListener("abort", pending.abort);
      pendingApprovals.delete(approvalId);
      resolve(decision);
    };
    const timer = setTimeout(() => {
      const pending = pendingApprovals.get(approvalId);
      if (pending?.signal && pending.abort) pending.signal.removeEventListener("abort", pending.abort);
      pendingApprovals.delete(approvalId);
      const message = "Approval timed out. The tool was not executed.";
      
      reject(new McpToolCallError("MCP_APPROVAL_TIMEOUT", message));
    }, 55000);
    const abort = () => {
      pendingApprovals.delete(approvalId);
      clearTimeout(timer);
      const message = "Approval was cancelled. The tool was not executed.";
      
      reject(new McpToolCallError("MCP_APPROVAL_CANCELLED", message));
    };
    pendingApprovals.set(approvalId, { resolve: finish, timer, signal, abort });
    signal?.addEventListener("abort", abort, { once: true });
    for (const contents of surfaces()) if (!contents.isDestroyed()) contents.send(IPC.mcpApprovalRequest, request);
    if (signal?.aborted) abort();
  });
}
async function authorizeMcpCall(entry: Entry, name: string, args: Record<string, unknown>, primitive: McpPrimitive, signal?: AbortSignal, contextUrl?: string, callId?: string, authorization?: { runId: string; token: string }) {
  const fallback = contextUrl ?? getActiveBrowserPageUrl() ?? (entry.config.transport === "http" ? entry.config.url : undefined);
  const targetUrls = extractTargets(args, fallback);
  const targetUrl = targetUrls[0];
  const targetOrigins = [...new Set(targetUrls.map(value => new URL(value).origin))];
  const targetOrigin = targetOrigins.length === 1 ? targetOrigins[0] : targetOrigins.length > 1 ? "Multiple target origins" : undefined;
  const risk = classifyRisk(name, primitive.annotations);
  const denied = domainRules("BROWSER_MCP_DOMAIN_DENYLIST");
  const allowed = domainRules("BROWSER_MCP_DOMAIN_ALLOWLIST");
  if (findDeniedOrigin(targetOrigins, denied)) throw new McpToolCallError("MCP_DOMAIN_BLOCKED", "A target domain is blocked by the MCP domain denylist.");
  const outsideAllowlist = Boolean(allowed.length && (!targetOrigins.length || targetOrigins.some(origin => !allowed.some(rule => matchesDomain(origin, rule)))));
  if (riskRequiresPrompt(risk) || outsideAllowlist) {
    const reason = risk === "code" ? "Arbitrary code execution is high risk. This call can only be approved once." :
      risk === "file" ? "This tool can upload, download, or otherwise transfer files." :
      risk === "auth" ? "This tool can change authentication or browser storage." :
      risk === "form" ? "This tool can submit or send form data." :
      outsideAllowlist ? "The target is outside the configured MCP domain allowlist." :
      "This tool can modify a page or external state.";
    const decision = await requestMcpApproval({ serverId: entry.config.id, toolName: name, targetUrl, targetOrigin, risk, reason, allowSession: false, argumentsPreview: approvalArguments(args, entry.config), callId }, signal);
    if (decision === "deny") throw new McpToolCallError("MCP_APPROVAL_DENIED", "The user denied this MCP tool call.");
  }
  if (signal?.aborted) throw new McpToolCallError("MCP_CALL_CANCELLED", "The MCP tool call was cancelled.");
  const binding = {
    runId: authorization?.runId ?? callId ?? randomUUID(),
    origin: getMcpToolDomain(entry.config.id),
    toolNamespace: entry.config.id + ":" + name,
    argsHash: hashArguments(args),
    expiresAt: Date.now() + 30000
  };
  const token = authorization?.token ?? issueCapability(binding);
  if (!consumeCapability(token, binding)) throw new McpToolCallError("MCP_CAPABILITY_INVALID", "Tool authorization is invalid, expired, or already consumed.");
}

const snapshot = () => [...entries.values()].map(entry => { const value = structuredClone(entry.state); value.primitives = value.primitives.map(item => item.kind === "tool" ? { ...item, enabled: isMcpToolEnabled(value.id, item.name) } : item); return value; });
function publish() {
  const states = snapshot();
  for (const contents of surfaces()) if (!contents.isDestroyed()) contents.send(IPC.mcpChanged, states);
}
function errorText(error: unknown, secrets: string[] = []) {
  let message = (error instanceof Error ? error.message : String(error))
    .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/(x-api-key\s*[:=]\s*)[^\s,;]+/gi, "$1[redacted]")
    .replace(/sk-[A-Za-z0-9_-]{12,}/g, "[redacted]");
  for (const secret of secrets) if (secret.length >= 8) message = message.split(secret).join("[redacted]");
  return message.slice(0, 1000);
}
function state(config: McpServerConfig, status: McpServerState["status"]): McpServerState {
  return { id: config.id, name: config.name, transport: config.transport, enabled: config.enabled, status, primitives: [] };
}
async function save() {
  const data = JSON.stringify({ version: 1, servers: [...entries.values()].map(entry => entry.config) }, null, 2);
  writes = writes.then(async () => {
    await mkdir(dirname(configPath), { recursive: true });
    const temp = configPath + ".tmp";
    await writeFile(temp, data, { mode: 0o600 });
    await chmod(temp, 0o600).catch(() => undefined);
    await rename(temp, configPath);
  });
  await writes;
}
async function load(): Promise<McpServerConfig[]> {
  try {
    const parsed = JSON.parse(await readFile(configPath, "utf8"));
    return Array.isArray(parsed.servers) ? parsed.servers.filter((item: any) =>
      item && typeof item.id === "string" && typeof item.name === "string" && ["stdio", "http"].includes(item.transport)) : [];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.error("Could not read MCP config:", errorText(error));
    return [];
  }
}
function resolveEnvValue(value: string, label: string) {
  const match = /^\$ENV:([A-Za-z_][A-Za-z0-9_]*)$/.exec(value);
  if (!match) return value;
  const resolved = process.env[match[1]];
  if (!resolved) throw new Error("Missing environment variable for " + label);
  return resolved;
}
function configSecrets(config: McpServerConfig) {
  const values = [...Object.values(config.env ?? {}), ...Object.values(config.headers ?? {})];
  if (config.bearerTokenEnv && process.env[config.bearerTokenEnv]) values.push(process.env[config.bearerTokenEnv]!);
  for (const value of [...values]) {
    const match = /^\$ENV:([A-Za-z_][A-Za-z0-9_]*)$/.exec(value);
    if (match && process.env[match[1]]) values.push(process.env[match[1]]!);
  }
  return values.filter((value): value is string => typeof value === "string" && value.length >= 8);
}
function redactMcpValue(value: unknown, config: McpServerConfig) {
  const serialized = JSON.stringify(value);
  if (serialized === undefined) return value;
  let safe = serialized;
  for (const secret of configSecrets(config)) safe = safe.split(secret).join("[redacted]");
  return JSON.parse(safe);
}
function makeTransport(config: McpServerConfig, egressSocketPath?: string, egressSocketDir?: string): Transport {
  if (config.transport === "stdio") {
    if (!config.command?.trim()) throw new Error("stdio command is required");
    const inherited = ["PATH", "HOME", "USER", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "TMPDIR", "LANG", "LC_ALL"];
    const env: Record<string, string> = {};
    for (const key of inherited) if (process.env[key]) env[key] = process.env[key]!;
    for (const [key, value] of Object.entries(config.env ?? {})) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || typeof value !== "string") continue;
      if (/(TOKEN|KEY|SECRET|PASSWORD|CREDENTIAL|AUTH)/i.test(key) && !value.startsWith("$ENV:")) throw new Error("Use an $ENV:NAME reference for secret variable " + key);
      env[key] = resolveEnvValue(value, key);
    }
    const executables = {
      bwrap: findExecutable("bwrap", env, process.platform),
      prlimit: findExecutable("prlimit", env, process.platform),
      setpriv: findExecutable("setpriv", env, process.platform),
      sandboxExec: findExecutable("sandbox-exec", env, process.platform),
      ip: findExecutable("ip", env, process.platform) ?? ["/usr/sbin/ip", "/sbin/ip"].find(path => process.platform === "linux" && existsSync(path))
    };
    const proxyPath = app.isPackaged ? join(process.resourcesPath, "app.asar.unpacked", "apps", "desktop", "dist-electron", "main", "mcp-stdio-proxy.js") : join(__dirname, "mcp-stdio-proxy.js");
    const egressBridgePath = app.isPackaged ? join(process.resourcesPath, "app.asar.unpacked", "apps", "desktop", "dist-electron", "main", "mcp-egress-bridge.js") : join(__dirname, "mcp-egress-bridge.js");
    const browserCachePath = env.PLAYWRIGHT_BROWSERS_PATH && env.PLAYWRIGHT_BROWSERS_PATH !== "0" ? resolve(env.PLAYWRIGHT_BROWSERS_PATH) : join(env.HOME ?? "", process.platform === "darwin" ? "Library" : "", ...(process.platform === "darwin" ? ["Caches", "ms-playwright"] : [".cache", "ms-playwright"]));
    const launch = buildMcpProcessLaunch({
      platform: process.platform,
      command: config.command,
      args: withPlaywrightSafetyArgs(config.command, config.args ?? []),
      cwd: config.cwd || undefined,
      env,
      proxyPath,
      egressBridgePath,
      runtimePaths: [process.execPath, egressBridgePath],
      runtimeDirectories: [browserCachePath],
      windowsJobScriptPath: app.isPackaged ? join(process.resourcesPath, "mcp-windows-job.ps1") : join(app.getAppPath(), "apps", "desktop", "src", "main", "mcp-windows-job.ps1"),
      egressSocketPath,
      egressSocketDir,
      allowUnsandboxed: process.env.BROWSER_MCP_ALLOW_UNSANDBOXED_STDIO === "1",
      executables
    });
    return new StdioClientTransport({ command: launch.command, args: launch.args, cwd: launch.cwd, env: launch.env });
  }
  if (!config.url) throw new Error("HTTP URL is required");
  const url = new URL(config.url);
  if (isUnsafeMcpIpLiteral(url.toString())) throw new Error("MCP endpoint uses a private or link-local IP literal. Use a trusted local loopback endpoint or an externally isolated service.");
  if (url.username || url.password || url.search || url.hash) throw new Error("MCP URLs must not embed credentials, query parameters or fragments; use environment-backed headers");
  if (url.protocol !== "https:" && !["localhost", "127.0.0.1", "::1"].includes(url.hostname)) throw new Error("Use HTTPS for remote MCP endpoints");
  const headers: Record<string, string> = {};
  for (const [key, value] of Object.entries(config.headers ?? {})) {
    if (/(authorization|cookie|api[-_]?key|token|secret)/i.test(key) && !value.startsWith("$ENV:")) throw new Error("Use an $ENV:NAME reference for secret header " + key);
    headers[key] = resolveEnvValue(value, key);
  }
  const token = config.bearerTokenEnv ? process.env[config.bearerTokenEnv] : undefined;
  if (config.bearerTokenEnv && !token) throw new Error("Configured bearer token environment variable is missing");
  if (token) headers.Authorization = "Bearer " + token;
  return new StreamableHTTPClientTransport(url, { requestInit: { headers }, fetch: createPinnedMcpFetch(url) });
}
function timeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout;
  return Promise.race([promise, new Promise<T>((_, reject) => { timer = setTimeout(() => reject(new Error(label + " timed out")), ms); })])
    .finally(() => clearTimeout(timer!));
}
async function close(entry: Entry) {
  entry.closing = true;
  entry.generation++;
  if (entry.retry) clearTimeout(entry.retry);
  entry.retry = undefined;
  const client = entry.client;
  const pid = childPids.get(entry.config.id) ?? (entry.transport instanceof StdioClientTransport ? entry.transport.pid ?? undefined : undefined);
  entry.client = undefined;
  entry.transport = undefined;
  await stopMcpTransport(
    pid,
    client ? () => timeout(client.close(), 4000, "MCP shutdown") : undefined,
    (childPid, signal) => killMcpProxy(childPid, signal),
    ms => new Promise(resolve => setTimeout(resolve, ms)),
    childPid => {
      try { process.kill(childPid, 0); return true; }
      catch (error) { return Boolean(error && typeof error === "object" && "code" in error && error.code === "EPERM"); }
    }
  );
  if (pid) childPids.delete(entry.config.id);
  const broker = entry.egressBroker;
  const brokerDir = entry.egressBrokerDir;
  entry.egressBroker = undefined;
  entry.egressBrokerDir = undefined;
  if (broker) await broker.close();
  if (brokerDir) await rm(brokerDir, { recursive: true, force: true });
  entry.closing = false;
}
function shortText(value: unknown, max = 500): string | undefined {
  return typeof value === "string" ? value.slice(0, max) : undefined;
}
function boundedSchema(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  try { return JSON.stringify(value).length <= 2048 ? value as Record<string, unknown> : { type: "invalid" }; }
  catch { return { type: "invalid" }; }
}
function normalize(id: string, tools: any[], resources: any[], prompts: any[]): McpPrimitive[] {
  return [
    ...tools.slice(0, 25).map(item => ({ id: id + ":tool:" + String(item.name).slice(0, 100), serverId: id, name: String(item.name).slice(0, 100), kind: "tool" as const, title: shortText(item.title), description: shortText(item.description), inputSchema: boundedSchema(item.inputSchema), annotations: item.annotations })),
    ...resources.slice(0, 25).map(item => ({ id: id + ":resource:" + String(item.uri).slice(0, 200), serverId: id, name: shortText(item.name, 100) ?? "resource", kind: "resource" as const, title: shortText(item.title), description: shortText(item.description), uri: shortText(item.uri, 200), mimeType: shortText(item.mimeType, 100) })),
    ...prompts.slice(0, 25).map(item => ({ id: id + ":prompt:" + String(item.name).slice(0, 100), serverId: id, name: String(item.name).slice(0, 100), kind: "prompt" as const, title: shortText(item.title), description: shortText(item.description), inputSchema: boundedSchema(item.arguments) }))
  ];
}
async function discover(client: Client, id: string) {
  const caps = client.getServerCapabilities() ?? {};
  const [tools, resources, prompts] = await Promise.all([
    caps.tools ? client.listTools().then(result => result.tools) : Promise.resolve([]),
    caps.resources ? client.listResources().then(result => result.resources) : Promise.resolve([]),
    caps.prompts ? client.listPrompts().then(result => result.prompts) : Promise.resolve([])
  ]);
  return normalize(id, tools, resources, prompts);
}
function schedule(entry: Entry) {
  if (!entry.config.enabled || entry.retry || entry.retries >= 5) return;
  const delay = Math.min(30000, 1000 * 2 ** entry.retries++);
  entry.state.status = "reconnecting";
  publish();
  entry.retry = setTimeout(() => { entry.retry = undefined; void connect(entry, true); }, delay);
}
async function connect(entry: Entry, retrying = false) {
  if (!entry.config.enabled) return;
  const generation = entry.generation + 1;
  await close(entry);
  entry.generation = generation;
  entry.state = { ...state(entry.config, retrying ? "reconnecting" : "connecting") };
  publish();
  try {
    const client = new Client({ name: "Browser", version: app.getVersion() || "0.1.0" });
    let egressSocketPath: string | undefined;
    let egressSocketDir: string | undefined;
    if (entry.config.transport === "stdio" && process.platform === "linux" && process.env.BROWSER_MCP_ALLOW_UNSANDBOXED_STDIO !== "1") {
      egressSocketDir = await mkdtemp(join("/var/tmp", "bmcp-" + randomUUID() + "-"));
      const socketPath = join(egressSocketDir, "egress.sock");
      const allowlist = domainRules("BROWSER_MCP_EGRESS_ALLOWLIST");
      const broker = new McpEgressBroker(socketPath, allowlist.length ? allowlist : domainRules("BROWSER_MCP_DOMAIN_ALLOWLIST"));
      entry.egressBroker = broker;
      entry.egressBrokerDir = egressSocketDir;
      egressSocketPath = await broker.start();
    }
    const transport = makeTransport(entry.config, egressSocketPath, egressSocketDir);
    entry.client = client;
    entry.transport = transport;
    transport.onerror = error => {
      if (entry.generation === generation && !entry.closing) {
        entry.state.status = "error";
        entry.state.error = errorText(error, configSecrets(entry.config));
        publish();
        schedule(entry);
      }
    };
    transport.onclose = () => {
      if (entry.generation === generation && !entry.closing && entry.config.enabled) {
        entry.state.status = "error";
        entry.state.error = "Connection closed";
        entry.state.primitives = [];
        publish();
        schedule(entry);
      }
    };
    await timeout(client.connect(transport), CONNECT_TIMEOUT, "MCP connect");
    if (transport instanceof StdioClientTransport && transport.pid) childPids.set(entry.config.id, transport.pid);
    if (entry.generation !== generation) return void client.close().catch(() => undefined);
    const primitives = await timeout(discover(client, entry.config.id), CONNECT_TIMEOUT, "MCP discovery");
    if (entry.generation !== generation) return;
    entry.retries = 0;
    entry.state = { ...state(entry.config, "connected"), serverInfo: client.getServerVersion() ?? undefined, primitives };
    publish();
  } catch (error) {
    if (entry.generation !== generation) return;
    await close(entry);
    entry.state.status = "error";
    entry.state.error = errorText(error, [...Object.values(entry.config.env ?? {}), ...Object.values(entry.config.headers ?? {}), entry.config.bearerTokenEnv ? process.env[entry.config.bearerTokenEnv] ?? "" : ""]);
    entry.state.primitives = [];
    publish();
    schedule(entry);
  }
}
export async function callMcpTool(serverId: string, name: string, args: Record<string, unknown>, signal?: AbortSignal, contextUrl?: string, callId?: string, authorization?: { runId: string; token: string }) {
  const entry = requireEntry(serverId);
  if (!args || typeof args !== "object" || Array.isArray(args) || JSON.stringify(args).length > 64000) throw new McpToolCallError("MCP_INVALID_ARGUMENTS", "MCP tool arguments are invalid or exceed the 64 KB limit.");
  if (entry.state.status !== "connected" || !entry.client) throw new McpToolCallError("MCP_UNAVAILABLE", "MCP server is not connected.");
  const client = entry.client;
  const primitive = entry.state.primitives.find(item => item.kind === "tool" && item.name === name);
  if (!primitive) throw new McpToolCallError("MCP_TOOL_NOT_FOUND", "Tool not found on this server.");
  const schemaError = validateToolArguments(args, primitive.inputSchema);
  if (schemaError) throw new McpToolCallError("MCP_INVALID_ARGUMENTS", schemaError);
  if (!isMcpToolEnabled(serverId, name)) throw new McpToolCallError("MCP_CONSENT_REVOKED", "This MCP tool is not enabled. Opt in through MCP Manager first.");
  if (signal?.aborted) throw new McpToolCallError("MCP_CALL_CANCELLED", "The MCP tool call was cancelled.");
  try {
    await authorizeMcpCall(entry, name, args, primitive, signal, contextUrl, callId, authorization);
    if (signal?.aborted) throw new McpToolCallError("MCP_CALL_CANCELLED", "The MCP tool call was cancelled.");
    if (entry.state.status !== "connected" || entry.client !== client) throw new McpToolCallError("MCP_SERVER_CHANGED", "The MCP server changed while approval was pending. Request the action again.");
    if (!isMcpToolEnabled(serverId, name)) throw new McpToolCallError("MCP_CONSENT_REVOKED", "MCP tool consent changed before dispatch.");
    const controller = new AbortController();
    const abort = () => controller.abort(signal?.reason ?? "Cancelled");
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    const timer = setTimeout(() => controller.abort("MCP tool call timed out"), CALL_TIMEOUT);
    try {
      const result = await client.callTool({ name, arguments: args }, { signal: controller.signal });
      if (JSON.stringify(result).length > 1000000) throw new McpToolCallError("MCP_RESULT_TOO_LARGE", "MCP tool result exceeds the 1 MB limit.");
      return redactMcpValue(result, entry.config);
    } catch (error) {
      if (error instanceof McpToolCallError) throw error;
      if (controller.signal.aborted) {
        const timedOut = String(controller.signal.reason).toLowerCase().includes("timed out");
        throw new McpToolCallError(timedOut ? "MCP_TOOL_TIMEOUT" : "MCP_CALL_CANCELLED", timedOut ? "MCP tool call timed out." : "MCP tool call was cancelled.");
      }
      throw new McpToolCallError("MCP_TOOL_FAILED", errorText(error, configSecrets(entry.config)));
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    }
  } catch (error) {
    if (error instanceof McpToolCallError) throw error;
    throw new McpToolCallError(signal?.aborted ? "MCP_CALL_CANCELLED" : "MCP_TOOL_FAILED", errorText(error, configSecrets(entry.config)));
  }
}
export function getMcpTool(serverId: string, name: string) {
  const entry = requireEntry(serverId);
  return entry.state.primitives.find(item => item.kind === "tool" && item.name === name);
}
export function getMcpServers() { return snapshot(); }
export function getMcpToolDomain(serverId: string) {
  const config = requireEntry(serverId).config;
  if (config.transport === "http" && config.url) { try { return new URL(config.url).origin; } catch { return "mcp:invalid-url"; } }
  return "mcp:local:" + serverId;
}
function requireEntry(id: string) {
  const entry = entries.get(id);
  if (!entry) throw new Error("Unknown MCP server");
  return entry;
}
export async function initializeMcpHost() {
  configPath = join(app.getPath("userData"), "mcp-servers.json");
  for (const config of await load()) {
    const entry: Entry = { config, state: state(config, config.enabled ? "disconnected" : "disabled"), generation: 0, retries: 0, closing: false };
    entries.set(config.id, entry);
  }
  publish();
  await Promise.all([...entries.values()].filter(entry => entry.config.enabled).map(entry => connect(entry)));
}
export function registerMcpIpc(assertTrusted: (event: Electron.IpcMainInvokeEvent) => void, getSurfaces: () => Electron.WebContents[]) {
  surfaces = getSurfaces;
  ipcMain.handle(IPC.mcpList, event => { assertTrusted(event); return snapshot(); });
  ipcMain.handle(IPC.mcpListTools, (event, serverId?: string): McpToolSummary[] => {
    assertTrusted(event);
    if (serverId !== undefined && (typeof serverId !== "string" || !entries.has(serverId))) throw new Error("Unknown MCP server");
    return snapshot().filter(server => !serverId || server.id === serverId).flatMap(server => server.primitives.filter(item => item.kind === "tool").map(item => ({
      serverId: server.id, name: item.name, enabled: item.enabled === true,
      risk: classifyRisk(item.name, item.annotations), description: item.description?.slice(0, 500)
    })));
  });
  ipcMain.handle(IPC.mcpServerStatus, (event): McpServerStatus[] => {
    assertTrusted(event);
    return snapshot().map(server => ({ id: server.id, name: server.name, status: server.status, enabled: server.enabled, error: server.error?.slice(0, 500) }));
  });
  ipcMain.handle(IPC.mcpAdd, async (event, input: Omit<McpServerConfig, "id">) => {
    assertTrusted(event);
    if (!input || typeof input !== "object" || JSON.stringify(input).length > 64000) throw new Error("Invalid or oversized MCP configuration");
    if (entries.size >= 20) throw new Error("The maximum of 20 MCP servers has been reached");
    const config = { ...input, id: randomUUID() } as McpServerConfig;
    if (typeof config.name !== "string" || !config.name.trim() || config.name.length > 120) throw new Error("MCP server names must be 1 to 120 characters");
    if (config.transport === "stdio") {
      for (const [key, value] of Object.entries(config.env ?? {})) if (/(TOKEN|KEY|SECRET|PASSWORD|CREDENTIAL|AUTH)/i.test(key) && !value.startsWith("$ENV:")) throw new Error("Use an $ENV:NAME reference for secret variable " + key);
    } else {
      for (const [key, value] of Object.entries(config.headers ?? {})) if (/(authorization|cookie|api[-_]?key|token|secret)/i.test(key) && !value.startsWith("$ENV:")) throw new Error("Use an $ENV:NAME reference for secret header " + key);
    }
    const entry: Entry = { config, state: state(config, config.enabled ? "disconnected" : "disabled"), generation: 0, retries: 0, closing: false };
    entries.set(config.id, entry);
    await save();
    if (config.enabled) await connect(entry);
    publish();
    return snapshot();
  });
  ipcMain.handle(IPC.mcpRemove, async (event, id: string) => {
    assertTrusted(event);
    const entry = requireEntry(id);
    await close(entry);
    entries.delete(id);
    await save();
    publish();
    return snapshot();
  });
  ipcMain.handle(IPC.mcpSetEnabled, async (event, id: string, enabled: boolean) => {
    assertTrusted(event);
    const entry = requireEntry(id);
    entry.config.enabled = enabled;
    entry.retries = 0;
    if (enabled) await connect(entry);
    else { await close(entry); entry.state = state(entry.config, "disabled"); }
    await save();
    publish();
    return snapshot();
  });
  ipcMain.handle(IPC.mcpSetToolEnabled, (event, id: string, name: string, enabled: boolean) => {
    assertTrusted(event);
    if (typeof name !== "string" || !name || name.length > 200 || typeof enabled !== "boolean") throw new Error("Invalid MCP tool permission");
    const entry = requireEntry(id);
    if (!entry.state.primitives.some(item => item.kind === "tool" && item.name === name)) throw new Error("Unknown MCP tool");
    setMcpToolEnabled(id, name, enabled);
    publish();
    return snapshot();
  });
  ipcMain.handle(IPC.mcpReconnect, async (event, id: string) => {
    assertTrusted(event);
    const entry = requireEntry(id);
    entry.retries = 0;
    await connect(entry, true);
    return snapshot();
  });
  ipcMain.handle(IPC.mcpCallTool, async (event, id: string, name: string, args: Record<string, unknown>, requestId: string) => {
    assertTrusted(event);
    if (typeof requestId !== "string" || !requestId || requestId.length > 120) throw new Error("Invalid MCP request id");
    if (toolCalls.has(requestId)) throw new Error("Duplicate tool call id");
    const controller = new AbortController();
    toolCalls.set(requestId, controller);
    const started = Date.now();
    try {
      const result = await callMcpTool(id, name, args, controller.signal, undefined, requestId);
      return { result, durationMs: Date.now() - started };
    } catch (error) {
      if (error instanceof McpToolCallError) throw new Error(JSON.stringify({ code: error.code, message: error.message }));
      throw error;
    } finally { toolCalls.delete(requestId); }
  });
  registerMcpApprovalResolveHandler(ipcMain, assertTrusted, pendingApprovals);
  ipcMain.handle(IPC.mcpCancelTool, (event, requestId: string) => {
    assertTrusted(event);
    toolCalls.get(requestId)?.abort("Cancelled by user");
  });
}
export async function shutdownMcpHost() {
  for (const controller of toolCalls.values()) controller.abort("Browser is shutting down");
  toolCalls.clear();
  for (const pending of pendingApprovals.values()) pending.resolve("deny");
  pendingApprovals.clear();
  await Promise.all([...entries.values()].map(close));
}
