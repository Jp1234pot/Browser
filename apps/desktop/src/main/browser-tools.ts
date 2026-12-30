import type { BrowserTab } from "@browser/shared";
import type { WebContents } from "electron";

type ActivePage = { state: BrowserTab; webContents: WebContents };
let getActivePage: (tabId?: string) => ActivePage | undefined = () => undefined;
let createAgentPage: (url: string) => Promise<string> = async () => { throw new Error("Agent browser isolation is unavailable."); };
let closeAgentPage: (tabId: string) => Promise<void> = async () => undefined;

export function setBrowserToolHost(host: {
  getActivePage: (tabId?: string) => ActivePage | undefined;
  createAgentPage: (url: string) => Promise<string>;
  closeAgentPage: (tabId: string) => Promise<void>;
}) {
  getActivePage = host.getActivePage;
  createAgentPage = host.createAgentPage;
  closeAgentPage = host.closeAgentPage;
}
export function createAgentBrowserPage(url: string) { return createAgentPage(url); }
export function closeAgentBrowserPage(tabId: string) { return closeAgentPage(tabId); }

const schema = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: "object", properties, required, additionalProperties: false
});
export const browserTools = [
  { name: "ask_human", description: "Pause the agent and ask the user a specific question when blocked, missing necessary context, or needing a human decision. Wait for the answer before continuing. Do not use for routine updates or to bypass the application approval gate.", input_schema: schema({ question: { type: "string", minLength: 1, maxLength: 2000, description: "A concise, specific question for the user." } }, ["question"]), annotations: { readOnlyHint: true, destructiveHint: false } },
  { name: "browser_get_active_tab", description: "Read the active browser tab URL and title.", input_schema: schema({}), annotations: { readOnlyHint: true, destructiveHint: false } },
  { name: "browser_read_page", description: "Extract readable visible DOM text and the current text selection from the active page. Limit output to the requested character count.", input_schema: schema({ maxChars: { type: "integer", minimum: 100, maximum: 20000 } }), annotations: { readOnlyHint: true, destructiveHint: false } },
  { name: "browser_screenshot", description: "Capture a screenshot of the active browser viewport. Returns a size-limited JPEG data URL.", input_schema: schema({}), annotations: { readOnlyHint: true, destructiveHint: false } },
  { name: "browser_navigate", description: "Navigate the active tab to an HTTP or HTTPS URL.", input_schema: schema({ url: { type: "string", description: "Destination URL" } }, ["url"]), annotations: { readOnlyHint: false, destructiveHint: false } },
  { name: "browser_click", description: "Click one element on the active page using a CSS selector.", input_schema: schema({ selector: { type: "string" } }, ["selector"]), annotations: { readOnlyHint: false, destructiveHint: false } },
  { name: "browser_fill", description: "Fill an input, textarea or contenteditable element on the active page using a CSS selector.", input_schema: schema({ selector: { type: "string" }, value: { type: "string" } }, ["selector", "value"]), annotations: { readOnlyHint: false, destructiveHint: false } }
] as const;

export function getBrowserTool(name: string) {
  return browserTools.find(tool => tool.name === name);
}
export function getActiveBrowserTabId() { return getActivePage()?.state.id; }
export function getActiveBrowserPageUrl(tabId?: string) { return getActivePage(tabId)?.state.url; }
export function browserToolDomain(tabId?: string) {
  const page = getActivePage(tabId);
  try { return page ? new URL(page.state.url).origin : "browser: no active tab"; }
  catch { return "browser: local"; }
}
export function getFrameProvenance(frameUrl: string, mainUrl: string, frameDepth: number) {
  const originOf = (value: string) => {
    try {
      const url = new URL(value);
      return url.protocol === "http:" || url.protocol === "https:" ? url.origin : null;
    } catch { return null; }
  };
  const origin = originOf(frameUrl);
  const mainOrigin = originOf(mainUrl);
  return { origin: origin ?? "opaque", frameDepth, isCrossOrigin: origin && mainOrigin ? origin !== mainOrigin : null };
}
export async function callBrowserTool(name: string, args: Record<string, unknown>, signal: AbortSignal, tabId?: string, expectedDomain?: string): Promise<unknown> {
  if (signal.aborted) throw new Error("Tool call cancelled");
  const page = getActivePage(tabId);
  if (!page || page.webContents.isDestroyed()) throw new Error("No active browser tab");
  const contents = page.webContents;
  let currentDomain = "browser: local";
  try { currentDomain = new URL(page.state.url).origin; } catch { /* about:blank */ }
  if (expectedDomain && currentDomain !== expectedDomain) throw new Error("The target tab changed domains after tool selection. Request the action again for the new page.");
  if (name === "browser_get_active_tab") return { title: page.state.title, url: page.state.url };
  if (name === "browser_read_page") {
    let remaining = Math.max(100, Math.min(20000, Number(args.maxChars) || 12000));
    const mainUrl = contents.mainFrame.url;
    const frames = contents.mainFrame.framesInSubtree.slice(0, 32);
    const observations = [];
    for (const frame of frames) {
      if (remaining <= 0) break;
      const frameUrl = frame.url;
      let depth = 0;
      let parent = frame.parent;
      while (parent && depth < 32) { depth++; parent = parent.parent; }
      const provenance = getFrameProvenance(frameUrl, mainUrl, depth);
      let content: unknown;
      try {
        content = await frame.executeJavaScript(`(() => ({ title: (document.title || "").slice(0, 512), selection: (window.getSelection()?.toString() || "").slice(0, 2000), text: (document.body?.innerText || "").slice(0, ${remaining}) }))()`);
        if (frame.url !== frameUrl) content = { unavailable: true, reason: "Frame navigated during observation." };
      } catch {
        content = { unavailable: true, reason: "Frame could not be observed." };
      }
      const textLength = content && typeof content === "object" && "text" in content && typeof content.text === "string" ? content.text.length : 0;
      remaining = Math.max(0, remaining - textLength);
      observations.push({ frameUrl, ...provenance, content });
    }
    return { frameCount: frames.length, truncatedFrames: Math.max(0, contents.mainFrame.framesInSubtree.length - frames.length), observations };
  }
  if (name === "browser_screenshot") {
    const captured = await contents.capturePage();
    const size = captured.getSize();
    const image = size.width > 1280 ? captured.resize({ width: 1280 }) : captured;
    const dataUrl = "data:image/jpeg;base64," + image.toJPEG(65).toString("base64");
    if (dataUrl.length > 1800000) throw new Error("Screenshot exceeds the 1.8 MB transfer limit");
    return { mimeType: "image/jpeg", ...image.getSize(), dataUrl };
  }
  if (name === "browser_navigate") {
    const url = new URL(String(args.url || ""));
    if (!["http:", "https:"].includes(url.protocol)) throw new Error("Only HTTP and HTTPS navigation is allowed");
    await contents.loadURL(url.toString());
    return { navigated: true, url: url.toString() };
  }
  if (name === "browser_click") {
    const selector = JSON.stringify(String(args.selector || ""));
    return contents.executeJavaScript(`(() => { const el = document.querySelector(${selector}); if (!el) throw new Error("Selector did not match an element"); el.scrollIntoView({ block: "center" }); el.click(); return { clicked: true, tag: el.tagName, text: (el.innerText || el.getAttribute("aria-label") || "").slice(0, 300) }; })()`);
  }
  if (name === "browser_fill") {
    const selector = JSON.stringify(String(args.selector || ""));
    const value = JSON.stringify(String(args.value ?? ""));
    return contents.executeJavaScript(`(() => { const el = document.querySelector(${selector}); if (!el) throw new Error("Selector did not match an element"); if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement || el.isContentEditable)) throw new Error("Target is not an editable control"); el.focus(); if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) { const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")?.set; setter?.call(el, ${value}); } else el.textContent = ${value}; el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); return { filled: true, tag: el.tagName }; })()`);
  }
  throw new Error("Unknown browser tool");
}
