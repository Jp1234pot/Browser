import { app, ipcMain } from "electron";
import { randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { IPC, McpPrimitive, McpServerConfig, McpServerState } from "@browser/shared";
import { isMcpToolEnabled, setMcpToolEnabled } from "./store";

type Transport = StdioClientTransport | StreamableHTTPClientTransport;
type Entry = { config: McpServerConfig; client?: Client; transport?: Transport; state: McpServerState; generation: number; retry?: NodeJS.Timeout; retries: number; closing: boolean };
const entries = new Map<string, Entry>();
const toolCalls = new Map<string, AbortController>();
const childPids = new Map<string, number>();
process.on("exit", () => {
  const pids = new Set([...childPids.values(), ...[...entries.values()].map(entry => entry.transport instanceof StdioClientTransport ? entry.transport.pid : null).filter((pid): pid is number => typeof pid === "number")]);
  for (const pid of pids) { try { process.kill(pid, "SIGKILL"); } catch {} }
});
let configPath = "";
let surfaces: () => Electron.WebContents[] = () => [];
let writes = Promise.resolve();
const CONNECT_TIMEOUT = 15000;
const CALL_TIMEOUT = 60000;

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
function makeTransport(config: McpServerConfig): Transport {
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
    return new StdioClientTransport({ command: config.command, args: config.args ?? [], cwd: config.cwd || undefined, env });
  }
  if (!config.url) throw new Error("HTTP URL is required");
  const url = new URL(config.url);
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
  return new StreamableHTTPClientTransport(url, { requestInit: { headers } });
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
  let graceful = false;
  if (client) {
    try { await timeout(client.close(), 4000, "MCP shutdown"); graceful = true; } catch { /* force-stop below */ }
  }
  if (pid && !graceful) {
    try { process.kill(pid, "SIGTERM"); } catch { childPids.delete(entry.config.id); }
    if (childPids.has(entry.config.id)) {
      await new Promise(resolve => setTimeout(resolve, 750));
      try { process.kill(pid, "SIGKILL"); } catch {}
      childPids.delete(entry.config.id);
    }
  } else if (pid) childPids.delete(entry.config.id);
  entry.closing = false;
}
function shortText(value: unknown, max = 500): string | undefined {
  return typeof value === "string" ? value.slice(0, max) : undefined;
}
function boundedSchema(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  try { return JSON.stringify(value).length <= 2048 ? value as Record<string, unknown> : { type: "object", properties: {} }; }
  catch { return { type: "object", properties: {} }; }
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
    const transport = makeTransport(entry.config);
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
export async function callMcpTool(serverId: string, name: string, args: Record<string, unknown>, signal?: AbortSignal) {
  const entry = requireEntry(serverId);
  if (JSON.stringify(args ?? {}).length > 64000) throw new Error("MCP tool arguments exceed the 64 KB limit");
  if (entry.state.status !== "connected" || !entry.client) throw new Error("MCP server is not connected");
  if (!entry.state.primitives.some(item => item.kind === "tool" && item.name === name)) throw new Error("Tool not found on this server");
  try {
    const result = await entry.client.callTool({ name, arguments: args }, { signal });
    if (JSON.stringify(result).length > 1000000) throw new Error("MCP tool result exceeds the 1 MB limit");
    return redactMcpValue(result, entry.config);
  } catch (error) {
    throw new Error(errorText(error, configSecrets(entry.config)));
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
    const entry = requireEntry(id);
    if (JSON.stringify(args ?? {}).length > 64000) throw new Error("MCP tool arguments exceed the 64 KB limit");
    if (entry.state.status !== "connected" || !entry.client) throw new Error("MCP server is not connected");
    const primitive = entry.state.primitives.find(item => item.kind === "tool" && item.name === name);
    if (!primitive) throw new Error("Tool not found on this server");
    if (!isMcpToolEnabled(id, name)) throw new Error("This MCP tool is not enabled. Opt in through MCP Manager first.");
    if (primitive.annotations?.readOnlyHint !== true || primitive.annotations?.destructiveHint === true) {
      throw new Error("Manual testing is limited to explicitly read-only tools. Use the assistant chat to approve mutating or unannotated tools.");
    }
    if (toolCalls.has(requestId)) throw new Error("Duplicate tool call id");
    const controller = new AbortController();
    toolCalls.set(requestId, controller);
    const timer = setTimeout(() => controller.abort("Tool call timed out"), CALL_TIMEOUT);
    const started = Date.now();
    try {
      if (JSON.stringify(args ?? {}).length > 64000) throw new Error("MCP tool arguments exceed the 64 KB limit");
      const result = await entry.client.callTool({ name, arguments: args }, { signal: controller.signal });
      if (JSON.stringify(result).length > 1000000) throw new Error("MCP tool result exceeds the 1 MB IPC limit");
      return { result: redactMcpValue(result, entry.config), durationMs: Date.now() - started };
    } catch (error) {
      throw new Error(errorText(error, configSecrets(entry.config)));
    } finally { clearTimeout(timer); toolCalls.delete(requestId); }
  });
  ipcMain.handle(IPC.mcpCancelTool, (event, requestId: string) => {
    assertTrusted(event);
    toolCalls.get(requestId)?.abort("Cancelled by user");
  });
}
export async function shutdownMcpHost() {
  for (const controller of toolCalls.values()) controller.abort("Browser is shutting down");
  toolCalls.clear();
  await Promise.all([...entries.values()].map(close));
}
