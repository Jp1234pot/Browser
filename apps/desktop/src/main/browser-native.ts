import type { BrowserTab } from "@browser/shared";
import type { WebContents } from "electron";
import { extractReadableContent, extractStructuredData } from "./research-engine.ts";

type Page = { state: BrowserTab; webContents: WebContents };
type Host = {
  getActivePage: (tabId?: string) => Page | undefined;
  createAgentPage?: (url: string) => Promise<string>;
  closeAgentPage?: (tabId: string) => Promise<void>;
  listAgentPages?: (rootTabId?: string) => BrowserTab[];
  activateAgentPage?: (tabId: string) => void;
};
let host: Host = { getActivePage: () => undefined };
const selectedTabs = new Map<string, string>();
const MAX_WAIT_MS = 30000;
const MAX_RETRIES = 2;

export function setNativeBrowserHost(value: Host) { host = value; selectedTabs.clear(); }
const schema = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties, required, additionalProperties: false });
const target = {
  refId: { type: "string", minLength: 1, maxLength: 160 },
  selector: { type: "string", minLength: 1, maxLength: 2048 },
  role: { type: "string", minLength: 1, maxLength: 80 },
  name: { type: "string", minLength: 1, maxLength: 512 },
  text: { type: "string", minLength: 1, maxLength: 512 },
  frameUrl: { type: "string", minLength: 1, maxLength: 2048 },
  frameIndex: { type: "integer", minimum: 0, maximum: 31 }
};
const targetRequired: string[] = [];
const targetSchema = (extra: Record<string, unknown>, required: string[] = targetRequired) => ({ type: "object", properties: { ...target, ...extra }, required, additionalProperties: false, anyOf: [{ type: "object", required: ["refId"] }, { type: "object", required: ["selector"] }, { type: "object", required: ["role", "name"] }, { type: "object", required: ["text"] }] });

export const nativeBrowserTools = [
  { name: "browser_search", description: "Search the web using the isolated Agent browser tab. Results retain their source URLs and snippets.", input_schema: schema({ query: { type: "string", minLength: 1, maxLength: 2000 } }, ["query"]), annotations: { readOnlyHint: false, destructiveHint: false } },
  { name: "browser_extract_page", description: "Extract readable article content, headings, links, tables and metadata from the selected page with source URL provenance.", input_schema: schema({ maxChars: { type: "integer", minimum: 500, maximum: 100000 } }), annotations: { readOnlyHint: true, destructiveHint: false } },
  { name: "extract_structured_data", description: "Validate caller-provided structured data against a strict JSON schema and attach citation URLs and evidence snippets. Supply values mapped from extracted page evidence.", input_schema: schema({ schema: { type: "object" }, data: {}, evidence: { type: "object", properties: { sourceUrl: { type: "string", minLength: 8, maxLength: 8192 }, text: { type: "string", minLength: 1, maxLength: 200000 } }, required: ["sourceUrl", "text"], additionalProperties: false }, citations: { type: "array", maxItems: 200, items: { type: "object", properties: { id: { type: "string", minLength: 1, maxLength: 100 }, url: { type: "string", minLength: 8, maxLength: 8192 }, snippet: { type: "string", minLength: 1, maxLength: 2000 } }, required: ["id", "url", "snippet"], additionalProperties: false } } }, ["schema", "data", "evidence", "citations"]), annotations: { readOnlyHint: true, destructiveHint: false } },
  { name: "browser_navigate", description: "Navigate the selected Agent tab, record redirects, and classify navigation failures. Only HTTP and HTTPS are allowed.", input_schema: schema({ url: { type: "string", minLength: 8, maxLength: 8192 } }, ["url"]), annotations: { readOnlyHint: false, destructiveHint: false } },
  { name: "browser_click", description: "Click a page element using a document ref, then CSS, role/name, or text fallback. Repeated submit clicks are guarded.", input_schema: targetSchema({}), annotations: { readOnlyHint: false, destructiveHint: false } },
  { name: "browser_fill", description: "Fill an editable control using a document ref, then CSS, role/name, or text fallback.", input_schema: targetSchema({ value: { type: "string", maxLength: 20000 } }, ["value"]), annotations: { readOnlyHint: false, destructiveHint: false } },
  { name: "browser_snapshot", description: "Return a bounded structured interactive DOM and accessibility-style tree. Interactive nodes receive document-scoped ref IDs; use them before selector or role/name/text fallbacks.", input_schema: schema({ maxNodes: { type: "integer", minimum: 20, maximum: 1200 }, includeText: { type: "boolean" } }), annotations: { readOnlyHint: true, destructiveHint: false } },
  { name: "browser_scroll", description: "Scroll the page or a selected scroll container, then wait for layout and lazy-loaded content to settle. This is a low-risk viewport operation.", input_schema: schema({ direction: { type: "string", enum: ["up", "down", "left", "right"] }, amount: { type: "integer", minimum: 50, maximum: 3000 }, containerSelector: { type: "string", maxLength: 2048 }, settleMs: { type: "integer", minimum: 100, maximum: 5000 } }, ["direction"]) , annotations: { readOnlyHint: true, destructiveHint: false } },
  { name: "browser_select", description: "Select an option in a native select control by value or visible label.", input_schema: targetSchema({ value: { type: "string", maxLength: 2000 }, label: { type: "string", maxLength: 2000 } }), annotations: { readOnlyHint: false, destructiveHint: false } },
  { name: "browser_check", description: "Set a checkbox or radio control to a requested checked state.", input_schema: targetSchema({ checked: { type: "boolean" } }, ["checked"]), annotations: { readOnlyHint: false, destructiveHint: false } },
  { name: "browser_press_key", description: "Send a bounded keyboard key or chord to the selected element or focused page.", input_schema: targetSchema({ key: { type: "string", minLength: 1, maxLength: 40 }, modifiers: { type: "array", items: { type: "string", enum: ["Control", "Alt", "Shift", "Meta"] }, maxItems: 4 } }, ["key"]), annotations: { readOnlyHint: false, destructiveHint: false } },
  { name: "browser_hover", description: "Move the pointer over a resolved element and dispatch pointer and mouse hover events. This is a low-risk pointer operation.", input_schema: targetSchema({}), annotations: { readOnlyHint: true, destructiveHint: false } },
  { name: "browser_wait", description: "Wait for a selector, visible text, URL condition, or network-idle state. The timeout is always capped at 30 seconds.", input_schema: { type: "object", properties: { condition: { type: "string", enum: ["selector", "text", "url", "network-idle"] }, selector: { type: "string", maxLength: 2048 }, text: { type: "string", maxLength: 1000 }, url: { type: "string", maxLength: 2048 }, timeoutMs: { type: "integer", minimum: 100, maximum: MAX_WAIT_MS } }, required: ["condition"], additionalProperties: false, anyOf: [{ type: "object", properties: { condition: { const: "selector" } }, required: ["selector"] }, { type: "object", properties: { condition: { const: "text" } }, required: ["text"] }, { type: "object", properties: { condition: { const: "url" } }, required: ["url"] }, { type: "object", properties: { condition: { const: "network-idle" } } }] }, annotations: { readOnlyHint: true, destructiveHint: false } },
  { name: "browser_tabs", description: "List, create, switch, or close tabs in the isolated Agent browser. Popups are represented as separate Agent tabs.", input_schema: schema({ action: { type: "string", enum: ["list", "create", "switch", "close"] }, tabId: { type: "string", maxLength: 128 }, url: { type: "string", maxLength: 8192 } }, ["action"]), annotations: { readOnlyHint: false, destructiveHint: false } },
  { name: "browser_frames", description: "Discover the main frame and nested frames, including cross-origin frames, with origin, depth, and frame provenance metadata.", input_schema: schema({}), annotations: { readOnlyHint: true, destructiveHint: false } }
] as const;

export function isNativeBrowserTool(name: string) { return nativeBrowserTools.some(tool => tool.name === name); }
export function isRefGenerationCurrent(refId: string, generation: string) { const match = /^br-([0-9a-f-]{36})-([0-9]+)$/.exec(refId); return Boolean(match && match[1] === generation); }
export function resolveTabTarget(tabIds: string[], requested?: string, active?: string) { const id = requested || active; if (!id || !tabIds.includes(id)) throw new Error("Unknown Agent tab."); return id; }

export function classifyNavigationError(error: unknown) {
  const value = error && typeof error === "object" ? error as { code?: unknown; message?: unknown; errno?: unknown } : {};
  const message = String(value.message ?? error ?? "");
  const embeddedCode = message.match(/ERR_[A-Z0-9_]+/)?.[0] ?? "";
  const code = String(value.code ?? value.errno ?? embeddedCode).toUpperCase();
  const transientCodes = new Set(["ERR_ABORTED", "ERR_TIMED_OUT", "ERR_CONNECTION_RESET", "ERR_CONNECTION_CLOSED", "ERR_CONNECTION_REFUSED", "ERR_NETWORK_CHANGED", "ERR_NAME_NOT_RESOLVED", "ERR_INTERNET_DISCONNECTED", "ERR_HTTP2_PROTOCOL_ERROR"]);
  const permanentCodes = new Set(["ERR_INVALID_URL", "ERR_UNSAFE_REDIRECT", "ERR_BLOCKED_BY_CLIENT", "ERR_CERT_AUTHORITY_INVALID", "ERR_CERT_COMMON_NAME_INVALID", "ERR_SSL_PROTOCOL_ERROR"]);
  if (transientCodes.has(code) || /timeout|temporar|connection reset|network changed|internet disconnected|name not resolved/i.test(message)) return { kind: "transient" as const, code: code || "NAVIGATION_TRANSIENT", message: message.slice(0, 500) };
  if (permanentCodes.has(code) || /invalid url|unsupported protocol|unsafe redirect|certificate/i.test(message)) return { kind: "permanent" as const, code: code || "NAVIGATION_PERMANENT", message: message.slice(0, 500) };
  return { kind: "unknown" as const, code: code || "NAVIGATION_UNKNOWN", message: message.slice(0, 500) };
}

function js(value: unknown) { return JSON.stringify(value); }
function groupFor(tabId?: string) { return host.listAgentPages?.(tabId) ?? []; }
function rootFor(tabId?: string) { return groupFor(tabId)[0]?.id ?? tabId; }
export function getNativeBrowserTabId(fallback?: string) {
  for (const rootId of selectedTabs.keys()) if (!host.getActivePage(rootId)) selectedTabs.delete(rootId);
  const group = groupFor(fallback);
  const root = group[0]?.id ?? fallback;
  const selected = root ? selectedTabs.get(root) : undefined;
  if (selected && group.some(tab => tab.id === selected)) return selected;
  if (root) selectedTabs.set(root, root);
  return root;
}
function setNativeSelectedTab(fallback: string | undefined, tabId: string | undefined) {
  const root = rootFor(fallback);
  if (!root) return;
  if (tabId) selectedTabs.set(root, tabId); else selectedTabs.delete(root);
}
export function nativeBrowserToolDomain(tabId?: string) {
  const page = host.getActivePage(getNativeBrowserTabId(tabId));
  try { return page ? new URL(page.state.url).origin : "browser: no active Agent tab"; }
  catch { return "browser: local"; }
}
function pageFor(tabId?: string) {
  const page = host.getActivePage(getNativeBrowserTabId(tabId));
  if (!page || page.webContents.isDestroyed()) throw new Error("The target browser tab is no longer available.");
  return page;
}
function frameDepth(frame: Electron.WebFrameMain) {
  let depth = 0, parent = frame.parent;
  while (parent && depth < 32) { depth++; parent = parent.parent; }
  return depth;
}
function provenance(frameUrl: string, mainUrl: string, depth: number) {
  const originOf = (value: string) => { try { const url = new URL(value); return ["http:", "https:"].includes(url.protocol) ? url.origin : null; } catch { return null; } };
  const origin = originOf(frameUrl), main = originOf(mainUrl);
  return { origin: origin ?? "opaque", frameUrl, frameDepth: depth, isCrossOrigin: Boolean(origin && main && origin !== main) };
}
const refRuntime = `(() => {
  const root = window;
  if (!root.__browserAutomationRefs) root.__browserAutomationRefs = { document: document, generation: crypto.randomUUID(), next: 1, nodes: new Map(), byNode: new WeakMap() };
  const state = root.__browserAutomationRefs;
  if (state.document !== document) { state.document = document; state.generation = crypto.randomUUID(); state.next = 1; state.nodes = new Map(); state.byNode = new WeakMap(); }
  return state;
})()`;
const resolveScript = (input: Record<string, unknown>) => `(() => {
  const state = ${refRuntime};
  const connected = el => !!el && el.isConnected && el.ownerDocument === document;
  const visible = el => { const r = el.getBoundingClientRect(), s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none"; };
  let el = null, stale = false, method = "";
  const refId = ${js(input.refId ?? "")};
  if (refId) {
    const candidate = state.nodes.get(refId);
    if (connected(candidate)) { el = candidate; method = "ref"; } else stale = true;
  }
  const selector = ${js(input.selector ?? "")};
  if (!el && selector) { try { el = document.querySelector(selector); if (el) method = "css"; } catch { throw new Error("Invalid CSS selector fallback."); } }
  const role = ${js(input.role ?? "")}, name = ${js(input.name ?? "")}, text = ${js(input.text ?? "")};
  if (!el && (role || name || text)) {
    const nodes = Array.from(document.querySelectorAll("button,a,input,textarea,select,[role],[contenteditable=true]")).slice(0, 5000);
    el = nodes.find(node => {
      const r = (node.getAttribute("role") || ({BUTTON:"button",A:"link",INPUT:node.type === "checkbox" ? "checkbox" : node.type === "radio" ? "radio" : "textbox",TEXTAREA:"textbox",SELECT:"combobox"}[node.tagName] || "")).toLowerCase();
      const n = (node.getAttribute("aria-label") || node.getAttribute("title") || node.innerText || node.value || "").trim().replace(/\\s+/g," ").slice(0,512);
      return (!role || r === role.toLowerCase()) && (!name || n === name) && (!text || (node.innerText || node.textContent || "").includes(text));
    }) || null;
    if (el) method = "semantic";
  }
  if (!el || !connected(el)) throw new Error(stale ? "STALE_ELEMENT: The ref is no longer connected; no fallback matched." : "ELEMENT_NOT_FOUND: No element matched the supplied target.");
  if (!visible(el)) throw new Error("ELEMENT_NOT_VISIBLE: Target is not visible.");
  return { el, method, stale };
})()`;

async function resolveElement(page: Page, args: Record<string, unknown>) {
  const frameUrl = typeof args.frameUrl === "string" ? args.frameUrl : "";
  const frameIndex = Number.isInteger(args.frameIndex) ? Number(args.frameIndex) : -1;
  const frames = page.webContents.mainFrame.framesInSubtree;
  const frame = frameIndex >= 0 ? frames[frameIndex] : frameUrl ? frames.find(item => item.url === frameUrl) : page.webContents.mainFrame;
  if (!frame) throw new Error("The requested frame is no longer available.");
  let lastError: unknown;
  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    try {
      const info = await frame.executeJavaScript(`(() => { const result = ${resolveScript(args)}; const el = result.el; return { method: result.method, stale: result.stale, tag: el.tagName, text: String(el.innerText || el.textContent || el.getAttribute("aria-label") || "").trim().slice(0,300), rect: (() => { const r=el.getBoundingClientRect(); return {x:r.x,y:r.y,width:r.width,height:r.height}; })() }; })()`);
      if (frame.url !== frameUrl && frameUrl) throw new Error("The target frame navigated during resolution.");
      return { frame, info };
    } catch (error) {
      lastError = error;
      if (!String(error).includes("STALE_ELEMENT") && !String(error).includes("ELEMENT_NOT_FOUND")) throw error;
      if (!args.selector && !args.role && !args.name && !args.text) break;
      await new Promise(resolve => setTimeout(resolve, 50 * (attempt + 1)));
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

async function snapshot(page: Page, args: Record<string, unknown>) {
  const maxNodes = Math.max(20, Math.min(1200, Number(args.maxNodes) || 500));
  const includeText = args.includeText !== false;
  const main = page.webContents.mainFrame;
  const frames = main.framesInSubtree.slice(0, 32);
  const output = [];
  let remainingNodes = maxNodes;
  for (const [frameIndex, frame] of frames.entries()) {
    if (remainingNodes <= 0) break;
    const frameLimit = remainingNodes;
    const frameUrl = frame.url, depth = frameDepth(frame);
    try {
      const result = await frame.executeJavaScript(`(() => {
        const state = ${refRuntime};
        const selector = "a[href],button,input,textarea,select,[role],[contenteditable=true],[tabindex]:not([tabindex='-1'])";
        const nodes = Array.from(document.querySelectorAll(selector)).slice(0, ${frameLimit});
        const items = nodes.map((el, index) => {
          let ref = state.byNode.get(el);
          if (!ref) { ref = "br-" + state.generation + "-" + state.next++; state.byNode.set(el, ref); }
          state.nodes.set(ref, el);
          const role = el.getAttribute("role") || ({A:"link",BUTTON:"button",INPUT:el.type === "checkbox" ? "checkbox" : el.type === "radio" ? "radio" : "textbox",TEXTAREA:"textbox",SELECT:"combobox"}[el.tagName] || "generic");
          const name = (el.getAttribute("aria-label") || el.getAttribute("title") || el.labels?.[0]?.innerText || el.innerText || el.value || "").trim().replace(/\\s+/g," ").slice(0,300);
          const text = ${includeText ? "String(el.innerText || el.textContent || '').trim().replace(/\\s+/g,' ').slice(0,500)" : "''"};
          return { refId: ref, role, name, text, tag: el.tagName.toLowerCase(), type: el.type || null, disabled: !!el.disabled, checked: !!el.checked, value: (el.type === "password" ? "[redacted]" : String(el.value || "").slice(0,200)), href: el.href || null, selector: el.id ? "#" + CSS.escape(el.id) : null, parentRole: el.parentElement?.getAttribute("role") || null };
        });
        const tree = Array.from(document.querySelectorAll("main,nav,header,footer,[role=main],[role=navigation],[role=dialog],[role=region],h1,h2,h3")).slice(0,200).map(el => ({ role: el.getAttribute("role") || el.tagName.toLowerCase(), name: (el.getAttribute("aria-label") || el.innerText || "").trim().replace(/\\s+/g," ").slice(0,300) }));
        const ariaText = Array.from(document.querySelectorAll("[aria-label],[aria-description],[title]")).slice(0,300).map(el => [el.getAttribute("aria-label"),el.getAttribute("aria-description"),el.getAttribute("title")].filter(Boolean).join(" ").slice(0,500)).filter(Boolean);
        const altText = Array.from(document.querySelectorAll("img[alt],area[alt],input[alt]")).slice(0,200).map(el => (el.getAttribute("alt") || "").slice(0,500)).filter(Boolean);
        const webmcpNodes = Array.from(document.querySelectorAll("*")).slice(0,5000).filter(el => Array.from(el.attributes).some(attr => /webmcp/i.test(attr.name))).slice(0,100).map(el => ({ tag: el.tagName.toLowerCase(), attributes: Object.fromEntries(Array.from(el.attributes).filter(attr => /webmcp/i.test(attr.name)).slice(0,20).map(attr => [attr.name,attr.value.slice(0,1000)])), text: (el.textContent || "").trim().slice(0,1000) }));
        const webmcpText = webmcpNodes.flatMap(item => [...Object.values(item.attributes), item.text]).filter(Boolean);
        const hiddenDomText = [], offscreenText = [];
        for (const el of Array.from(document.querySelectorAll("body *")).slice(0,4000)) {
          const value = (el.childElementCount === 0 ? el.textContent : "").trim().replace(/\\s+/g," ").slice(0,500);
          if (!value) continue;
          const style = getComputedStyle(el), rect = el.getBoundingClientRect();
          if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) <= 0.01 || el.getAttribute("aria-hidden") === "true") hiddenDomText.push(value);
          else if (rect.bottom < -100 || rect.right < -100 || rect.top > innerHeight + 100 || rect.left > innerWidth + 100) offscreenText.push(value);
          if (hiddenDomText.length >= 100 && offscreenText.length >= 100) break;
        }
        const signals = { hiddenDomText: hiddenDomText.slice(0,100), offscreenText: offscreenText.slice(0,100), ariaText, altText, webmcpText };
        return { title: document.title, url: location.href, documentGeneration: state.generation, interactive: items, landmarks: tree, text: (document.body?.innerText || "").slice(0,12000), webmcp: webmcpNodes, signals };
      })()`) as { interactive: unknown[]; [key: string]: unknown };
      if (frame.url !== frameUrl) throw new Error("Frame navigated while snapshot was being collected.");
      remainingNodes -= result.interactive.length;
      output.push({ frameIndex, ...provenance(frameUrl, main.url, depth), ...result });
    } catch (error) {
      output.push({ frameIndex, ...provenance(frameUrl, main.url, depth), unavailable: true, reason: String(error).slice(0,300) });
    }
  }
  return { title: page.state.title, url: page.state.url, frameCount: output.length, nodeCount: maxNodes - remainingNodes, truncatedFrames: Math.max(0, main.framesInSubtree.length - output.length), frames: output };
}

async function waitFor(page: Page, args: Record<string, unknown>, signal: AbortSignal) {
  const condition = String(args.condition || "");
  if (condition === "selector" && !String(args.selector || "")) throw new Error("selector is required for selector waits.");
  if (condition === "text" && !String(args.text || "")) throw new Error("text is required for text waits.");
  if (condition === "url" && !String(args.url || "")) throw new Error("url is required for URL waits.");
  const timeout = Math.max(100, Math.min(MAX_WAIT_MS, Number(args.timeoutMs) || 10000));
  const deadline = Date.now() + timeout;
  let stable = 0;
  while (Date.now() < deadline) {
    if (signal.aborted) throw new Error("Tool call cancelled");
    let ready = false, detail: unknown;
    if (condition === "selector") {
      const selector = js(String(args.selector || ""));
      ready = await page.webContents.executeJavaScript(`(() => { try { const e=document.querySelector(${selector}); if(!e) return false; const r=e.getBoundingClientRect(),s=getComputedStyle(e); return r.width>0 && r.height>0 && s.display!=="none" && s.visibility!=="hidden"; } catch { return false; } })()`);
      detail = { selector: args.selector };
    } else if (condition === "text") {
      const text = js(String(args.text || ""));
      ready = await page.webContents.executeJavaScript(`(document.body?.innerText || "").includes(${text})`);
      detail = { text: args.text };
    } else if (condition === "url") {
      const expected = String(args.url || "");
      ready = page.webContents.getURL().includes(expected);
      detail = { url: page.webContents.getURL() };
    } else if (condition === "network-idle") {
      const idle = await page.webContents.executeJavaScript(`(() => { const now=performance.now(); const active=performance.getEntriesByType("resource").filter(e => now-e.startTime < 15000 && e.responseEnd===0); return active.length===0; })()`).catch(() => false);
      ready = idle && !page.webContents.isLoadingMainFrame();
      stable = ready ? stable + 1 : 0;
      ready = stable >= 3;
      detail = { stableSamples: stable };
    } else throw new Error("Unsupported wait condition.");
    if (ready) return { condition, satisfied: true, elapsedMs: timeout - Math.max(0, deadline - Date.now()), detail };
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw Object.assign(new Error("Browser wait timed out."), { code: "BROWSER_WAIT_TIMEOUT", condition });
}

export async function inspectNativeBrowserAction(args: Record<string, unknown>, tabId?: string): Promise<{ tag: string; type: string; role: string; label: string; text: string; isSubmit: boolean; isFileInput: boolean; formAction: string }> {
  const page = pageFor(tabId);
  const resolved = await resolveElement(page, args);
  return await resolved.frame.executeJavaScript(`(() => {
    const { el }=${resolveScript(args)};
    const label=String(el.getAttribute("aria-label") || el.getAttribute("title") || el.innerText || el.value || "").slice(0,500);
    const type=String(el.getAttribute("type") || "");
    const tag=String(el.tagName || "").toLowerCase();
    const role=String(el.getAttribute("role") || "");
    const submit=el.matches("button[type=submit],input[type=submit]") || (tag==="button" && (!el.getAttribute("type") || type==="submit"));
    return { tag, type, role, label, text:String(el.innerText || "").slice(0,500), isSubmit:Boolean(submit), isFileInput:tag==="input" && type==="file", formAction:String(el.closest("form")?.getAttribute("action") || "").slice(0,500) };
  })()`) as { tag: string; type: string; role: string; label: string; text: string; isSubmit: boolean; isFileInput: boolean; formAction: string };
}

export async function callNativeBrowserTool(name: string, args: Record<string, unknown>, signal: AbortSignal, tabId?: string): Promise<unknown> {
  if (signal.aborted) throw new Error("Tool call cancelled");
  if (name === "browser_tabs") {
    const action = String(args.action || "");
    const currentTabId = getNativeBrowserTabId(tabId);
    const agentTabs = (rootId = currentTabId) => host.listAgentPages?.(rootId) ?? [];
    if (action === "list") return { tabs: agentTabs(), activeTabId: currentTabId ?? null };
    if (action === "create") {
      if (!host.createAgentPage) throw new Error("Agent tab creation is unavailable.");
      const url = String(args.url || "about:blank");
      if (url !== "about:blank" && !url.startsWith("https://") && !url.startsWith("http://")) throw new Error("Only HTTP and HTTPS tabs are allowed.");
      const created = await host.createAgentPage(url);
      setNativeSelectedTab(currentTabId, created); host.activateAgentPage?.(created);
      return { created: true, tabId: created, tabs: agentTabs(created) };
    }
    if (action === "switch") {
      const id = resolveTabTarget(agentTabs().map(tab => tab.id), String(args.tabId || ""));
      setNativeSelectedTab(currentTabId, id); host.activateAgentPage?.(id);
      return { switched: true, tabId: id };
    }
    if (action === "close") {
      const group = agentTabs();
      const id = resolveTabTarget(group.map(tab => tab.id), String(args.tabId || ""), currentTabId);
      if (group[0]?.id === id) throw new Error("The primary Agent tab stays open until the run ends.");
      const rootTabId = group[0]?.id ?? currentTabId;
      const nextTabId = group.find(tab => tab.id !== id)?.id;
      await host.closeAgentPage?.(id);
      if (currentTabId === id) setNativeSelectedTab(rootTabId, nextTabId);
      return { closed: true, tabId: id, activeTabId: getNativeBrowserTabId(currentTabId), tabs: agentTabs(nextTabId ?? currentTabId) };
    }
    throw new Error("Unknown browser_tabs action.");
  }
  const page = pageFor(tabId);
  if (name === "browser_navigate") {
    let url: URL;
    try { url = new URL(String(args.url || "")); } catch { throw Object.assign(new Error("Invalid navigation URL."), { code: "ERR_INVALID_URL" }); }
    if (!["http:", "https:"].includes(url.protocol)) throw Object.assign(new Error("Only HTTP and HTTPS navigation is allowed."), { code: "ERR_INVALID_URL" });
    const redirects: string[] = [];
    const onRedirect = (_event: Electron.Event, nextUrl: string) => { if (redirects.length < 20) redirects.push(nextUrl.slice(0,2048)); };
    const stop = () => { if (!page.webContents.isDestroyed()) page.webContents.stop(); };
    let abortHandler: (() => void) | undefined;
    const aborted = new Promise<never>((_, reject) => {
      abortHandler = () => { stop(); reject(new Error("Tool call cancelled")); };
      signal.addEventListener("abort", abortHandler, { once: true });
    });
    page.webContents.on("will-redirect", onRedirect);
    let attempts = 0;
    try {
      while (true) {
        if (signal.aborted) throw new Error("Tool call cancelled");
        try {
          const load = new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => { stop(); reject(Object.assign(new Error("Navigation timed out."), { code: "ERR_TIMED_OUT" })); }, 45000);
            page.webContents.loadURL(url.toString()).then(() => { clearTimeout(timer); resolve(); }, error => { clearTimeout(timer); reject(error); });
          });
          await Promise.race([load, aborted]);
          break;
        } catch (error) {
          const classification = classifyNavigationError(error);
          const retryable = classification.kind === "transient" && ["ERR_TIMED_OUT", "ERR_CONNECTION_RESET", "ERR_CONNECTION_CLOSED", "ERR_NETWORK_CHANGED"].includes(classification.code);
          if (!retryable || attempts >= 1) throw Object.assign(new Error(classification.message), { code: classification.code, classification: classification.kind, redirects, attempts: attempts + 1 });
          attempts++;
          await new Promise(resolve => setTimeout(resolve, 250));
        }
      }
      return { navigated: true, url: page.webContents.getURL(), redirects, attempts: attempts + 1 };
    } finally {
      if (abortHandler) signal.removeEventListener("abort", abortHandler);
      page.webContents.removeListener("will-redirect", onRedirect);
    }
  }
  if (name === "browser_click" || name === "browser_fill") {
    const resolved = await resolveElement(page, args);
    return resolved.frame.executeJavaScript(`(() => { const {el}=${resolveScript(args)}; ${name === "browser_click" ? `const form=el.closest("form"), submit=el.matches("button[type=submit],input[type=submit]") || (el.tagName==="BUTTON" && (!el.getAttribute("type") || el.getAttribute("type")==="submit")); if(submit) { const state=window.__browserSubmitGuard || (window.__browserSubmitGuard=new WeakMap()); const now=Date.now(),last=state.get(form || el) || 0; if(now-last<1800) throw new Error("DUPLICATE_SUBMIT_GUARDED: A repeated submit was blocked."); state.set(form || el,now); } el.scrollIntoView({block:"center"}); el.click(); return {clicked:true,tag:el.tagName,text:String(el.innerText || el.getAttribute("aria-label") || "").slice(0,300)};` : `if(!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el.isContentEditable)) throw new Error("Target is not editable."); const value=${js(String(args.value ?? ""))}; el.focus(); if(el.isContentEditable) el.textContent=value; else { const setter=Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),"value")?.set; setter?.call(el,value); } el.dispatchEvent(new Event("input",{bubbles:true})); el.dispatchEvent(new Event("change",{bubbles:true})); return {filled:true,tag:el.tagName};`} } )()`);
  }
  if (name === "browser_search") {
    const query = String(args.query || "").trim();
    if (!query || query.length > 2000) throw new Error("Search query must contain 1 to 2000 characters.");
    const searchUrl = "https://html.duckduckgo.com/html/?q=" + encodeURIComponent(query);
    await page.webContents.loadURL(searchUrl);
    const raw = await page.webContents.executeJavaScriptInIsolatedWorld(999, [{ code: `(() => {
      const rows = Array.from(document.querySelectorAll(".result, .results .web-result")).slice(0, 30);
      return rows.map(row => {
        const link = row.querySelector("a.result__a, a.result-link, h2 a");
        const snippet = row.querySelector(".result__snippet, .result-snippet");
        if (!link) return null;
        let url = link.href;
        try { url = new URL(url).searchParams.get("uddg") || url; } catch { /* Keep the observed result URL. */ }
        return { title: (link.innerText || link.textContent || "").trim().slice(0,500), url, snippet: (snippet?.innerText || snippet?.textContent || "").trim().slice(0,2000) };
      }).filter(Boolean);
    })()` }]) as Array<{ title: string; url: string; snippet: string }>;
    return { query, provider: "browser-tab", results: raw.filter(item => { try { return ["http:", "https:"].includes(new URL(item.url).protocol); } catch { return false; } }).slice(0, 30).map(item => ({ ...item, provider: "browser-tab" })) };
  }
  if (name === "browser_extract_page") {
    const maxChars = Math.max(500, Math.min(100000, Number(args.maxChars) || 30000));
    const raw = await page.webContents.executeJavaScriptInIsolatedWorld(999, [{ code: `(() => {
      const clean = value => String(value || "").trim().replace(/\\s+/g, " ").slice(0, 2000);
      const article = document.querySelector("main article, article, main, [role=main]") || document.body;
      const textRoot = article.cloneNode(true);
      textRoot.querySelectorAll("script,style,noscript,nav,footer,header,form,button,[aria-hidden=true]").forEach(node => node.remove());
      const headings = Array.from(article.querySelectorAll("h1,h2,h3,h4,h5,h6")).slice(0,200).map(node => ({ level: Number(node.tagName.slice(1)), text: clean(node.innerText || node.textContent) }));
      const links = Array.from(article.querySelectorAll("a[href]")).slice(0,500).map(node => ({ text: clean(node.innerText || node.textContent), url: node.href, rel: node.rel || "" }));
      const tables = Array.from(article.querySelectorAll("table")).slice(0,100).map(table => ({
        caption: clean(table.querySelector("caption")?.innerText),
        headers: Array.from(table.querySelectorAll("thead th")).slice(0,50).map(cell => clean(cell.innerText)),
        rows: Array.from(table.querySelectorAll("tr")).slice(0,500).map(row => Array.from(row.querySelectorAll("th,td")).slice(0,50).map(cell => clean(cell.innerText)))
      }));
      const metadata = {};
      for (const node of Array.from(document.querySelectorAll("meta[name],meta[property]")).slice(0,100)) {
        const key = node.getAttribute("name") || node.getAttribute("property");
        const value = node.getAttribute("content");
        if (key && value) metadata[key] = clean(value);
      }
      return {
        url: location.href, title: document.title,
        description: document.querySelector('meta[name="description"]')?.content || "",
        canonicalUrl: document.querySelector('link[rel="canonical"]')?.href || location.href,
        language: document.documentElement.lang || "",
        headings, text: (textRoot.innerText || textRoot.textContent || "").slice(0, ${maxChars}),
        links, tables, metadata
      };
    })()` }]) as Parameters<typeof extractReadableContent>[0];
    if (page.webContents.getURL() !== raw.url) throw new Error("Page navigated during extraction; retry on the current page.");
    return extractReadableContent(raw);
  }
  if (name === "extract_structured_data") {
    return extractStructuredData({
      schema: args.schema,
      data: args.data,
      evidence: args.evidence as { sourceUrl: string; text: string },
      citations: Array.isArray(args.citations) ? args.citations as Array<{ id: string; url: string; snippet: string }> : []
    });
  }
  if (name === "browser_snapshot") return snapshot(page, args);
  if (name === "browser_frames") {
    const main = page.webContents.mainFrame;
    return { frames: main.framesInSubtree.slice(0,64).map((frame, index) => ({ frameId: "frame-" + index, frameIndex: index, url: frame.url, name: frame.name, parentFrameUrl: frame.parent?.url ?? null, ...provenance(frame.url, main.url, frameDepth(frame)) })) };
  }
  if (name === "browser_wait") return waitFor(page, args, signal);
  if (name === "browser_scroll") {
    const direction = String(args.direction || "down"), amount = Math.max(50, Math.min(3000, Number(args.amount) || 700));
    const selector = js(String(args.containerSelector || ""));
    const settle = Math.max(100, Math.min(5000, Number(args.settleMs) || 500));
    const result = await page.webContents.executeJavaScript(`(() => {
      const selector=${selector}; let el=null;
      if(selector) el=document.querySelector(selector);
      if(!el) { let node=document.activeElement; while(node && node!==document.body) { const s=getComputedStyle(node); if((s.overflowY==="auto"||s.overflowY==="scroll"||s.overflowX==="auto"||s.overflowX==="scroll") && (node.scrollHeight>node.clientHeight+2||node.scrollWidth>node.clientWidth+2)) {el=node;break;} node=node.parentElement; } }
      if(!el) el=document.scrollingElement || document.documentElement;
      const before={top:el.scrollTop,left:el.scrollLeft,height:el.scrollHeight,width:el.scrollWidth}; window.__browserScrollTarget=el;
      const delta=${amount};
      if(${js(direction)}==="down") el.scrollBy({top:delta,behavior:"instant"});
      if(${js(direction)}==="up") el.scrollBy({top:-delta,behavior:"instant"});
      if(${js(direction)}==="right") el.scrollBy({left:delta,behavior:"instant"});
      if(${js(direction)}==="left") el.scrollBy({left:-delta,behavior:"instant"});
      window.__browserScrollTarget=el; return {container:el===document.scrollingElement?"document":el.tagName.toLowerCase(),before};
    })()`);
    let after = result.before;
    let stableSamples = 0;
    for (let sample = 0; sample < 12; sample++) {
      await new Promise(resolve => setTimeout(resolve, Math.max(100, Math.min(500, settle / 2))));
      const next = await page.webContents.executeJavaScript(`(() => { const el=window.__browserScrollTarget || document.scrollingElement || document.documentElement; return {top:el.scrollTop,left:el.scrollLeft,height:el.scrollHeight,width:el.scrollWidth}; })()`);
      stableSamples = next.height === after.height && next.width === after.width ? stableSamples + 1 : 0;
      after = next;
      if (stableSamples >= 2) break;
    }
    return { ...result, after, lazyLoadSettled: stableSamples >= 2, stableSamples };
  }
  if (name === "browser_select" || name === "browser_check" || name === "browser_press_key" || name === "browser_hover") {
    const resolved = await resolveElement(page, args);
    if (name === "browser_press_key") {
      await resolved.frame.executeJavaScript(`(() => { const {el}=${resolveScript(args)}; el.focus(); })()`);
      const key = String(args.key || "");
      const allowed = /^(Enter|Tab|Escape|Backspace|Delete|ArrowUp|ArrowDown|ArrowLeft|ArrowRight|Home|End|PageUp|PageDown|Space|[A-Za-z0-9])$/;
      if (!allowed.test(key)) throw new Error("Unsupported key.");
      const modifierMap: Record<string, "control" | "alt" | "shift" | "meta"> = { Control: "control", Alt: "alt", Shift: "shift", Meta: "meta" };
      const modifiers = (Array.isArray(args.modifiers) ? args.modifiers : []).map(value => modifierMap[String(value)]).filter((value): value is "control" | "alt" | "shift" | "meta" => value !== undefined);
      page.webContents.sendInputEvent({ type: "keyDown", keyCode: key === "Space" ? " " : key, modifiers });
      page.webContents.sendInputEvent({ type: "keyUp", keyCode: key === "Space" ? " " : key, modifiers });
      return { pressed: key, modifiers };
    }
    const operation = name === "browser_select" ? `if(!(el instanceof HTMLSelectElement)) throw new Error("Target is not a select control."); const value=${js(String(args.value ?? ""))}; const label=${js(String(args.label ?? ""))}; const option=Array.from(el.options).find(o=>(value && o.value===value) || (label && o.text.trim()===label)); if(!option) throw new Error("Select option was not found."); const setter=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,"value")?.set; setter?.call(el,option.value); el.dispatchEvent(new Event("input",{bubbles:true})); el.dispatchEvent(new Event("change",{bubbles:true})); return {selected:true,value:el.value,label:option.text};` :
      name === "browser_check" ? `if(!(el instanceof HTMLInputElement) || !["checkbox","radio"].includes(el.type)) throw new Error("Target is not a checkbox or radio."); const checked=${js(args.checked === true)}; if(el.checked!==checked) { if(el.type==="radio" && !checked) throw new Error("A radio control cannot be unchecked directly."); el.click(); } return {checked:el.checked};` :
      `const r=el.getBoundingClientRect(); const x=r.left+r.width/2,y=r.top+r.height/2; for(const type of ["pointerover","pointerenter"]) el.dispatchEvent(new PointerEvent(type,{bubbles:true,clientX:x,clientY:y,view:window})); for(const type of ["mouseover","mouseenter","mousemove"]) el.dispatchEvent(new MouseEvent(type,{bubbles:true,clientX:x,clientY:y,view:window})); return {hovered:true};`;
    return resolved.frame.executeJavaScript(`(() => { const {el}=${resolveScript(args)}; ${operation} })()`);
  }
  throw new Error("Unknown native browser tool.");
}
