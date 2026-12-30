import { createHash } from "node:crypto";
import type { BrowserTab } from "@browser/shared";
import type { Session, WebContents } from "electron";
import { buildMutationEvidence, type MutationEvidence, type MutationSnapshot } from "./browser-mutation.ts";

type ActivePage = { state: BrowserTab; webContents: WebContents; session: Session };
type BrowserMutationResult = { __browserMutation: true; value: unknown; evidence?: MutationEvidence; captureError?: string };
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
export function withBrowserMutationEvidence(tabId: string | undefined, tool: string, action: () => Promise<unknown>) {
  const page = getActivePage(tabId);
  if (!page || page.webContents.isDestroyed()) throw new Error("No active browser tab");
  return withMutationEvidence(page, tool, action);
}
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
function redactMutationUrl(value: string) {
  try {
    const url = new URL(value);
    url.username = "";
    url.password = "";
    url.hash = "";
    for (const name of [...url.searchParams.keys()]) if (/(token|secret|password|key|auth|session|code|credential)/i.test(name)) url.searchParams.set(name, "[redacted]");
    return url.toString().slice(0, 2048);
  } catch { return value.slice(0, 2048); }
}
async function captureMutationSnapshot(page: ActivePage): Promise<MutationSnapshot> {
  const raw = await page.webContents.executeJavaScript(`(() => {
    const readStorage = name => {
      const result = {};
      let remaining = 262144;
      try {
        const storage = window[name];
        for (let i = 0; i < Math.min(storage.length, 256) && remaining > 0; i++) {
          const key = storage.key(i);
          if (key !== null) {
            const value = (storage.getItem(key) || "").slice(0, Math.min(8192, remaining));
            result[key] = value;
            remaining -= value.length;
          }
        }
      } catch {}
      return result;
    };
    const forms = Array.from(document.querySelectorAll("input,textarea,select,[contenteditable=true]")).slice(0, 256).map((element, index) => {
      const inputType = String(element.type || "").toLowerCase();
      const identity = element.id || element.name || String(index);
      const sensitive = inputType === "password" || /password|token|secret|authorization|api[-_]?key|credit.?card|cvv|csrf|otp|verification/i.test(String(element.name || "") + " " + String(element.id || "") + " " + String(element.autocomplete || ""));
      const value = element.isContentEditable ? element.textContent || "" : element.value ?? "";
      return { key: element.tagName.toLowerCase() + ":" + identity, value: String(value).slice(0, 4096), sensitive };
    });
    const html = document.documentElement?.outerHTML || "";
    return {
      url: location.href,
      title: document.title || "",
      html: html.slice(0, 1000000),
      domTruncated: html.length > 1000000,
      elementCount: document.querySelectorAll("*").length,
      localStorage: readStorage("localStorage"),
      sessionStorage: readStorage("sessionStorage"),
      forms
    };
  })()`);
  const cookies = await page.session.cookies.get({ url: raw.url }).catch(() => []);
  return {
    url: redactMutationUrl(String(raw.url || "")),
    title: String(raw.title || "").slice(0, 512),
    domHash: createHash("sha256").update(String(raw.html || "")).digest("hex"),
    elementCount: Math.max(0, Number(raw.elementCount) || 0),
    localStorage: raw.localStorage && typeof raw.localStorage === "object" ? raw.localStorage as Record<string, string> : {},
    sessionStorage: raw.sessionStorage && typeof raw.sessionStorage === "object" ? raw.sessionStorage as Record<string, string> : {},
    forms: Array.isArray(raw.forms) ? raw.forms.slice(0, 256) : [],
    cookies: cookies.slice(0, 256).map(cookie => ({
      key: cookie.name + "|" + cookie.domain + "|" + cookie.path,
      valueHash: createHash("sha256").update(JSON.stringify([cookie.value, cookie.secure, cookie.httpOnly, cookie.sameSite, cookie.expirationDate, cookie.session])).digest("hex")
    })),
    domTruncated: raw.domTruncated === true
  };
}
async function withMutationEvidence(page: ActivePage, tool: string, action: () => Promise<unknown>): Promise<BrowserMutationResult> {
  let before: MutationSnapshot | undefined;
  let beforeError: string | undefined;
  try { before = await captureMutationSnapshot(page); }
  catch (error) { beforeError = String(error).slice(0, 300); }
  let value: unknown;
  let actionError: unknown;
  try { value = await action(); }
  catch (error) { actionError = error; }
  await new Promise(resolve => setTimeout(resolve, 100));
  let after: MutationSnapshot | undefined;
  let afterError: string | undefined;
  try { after = await captureMutationSnapshot(page); }
  catch (error) { afterError = String(error).slice(0, 300); }
  const evidence = before && after ? buildMutationEvidence(tool, before, after) : undefined;
  const captureError = [beforeError, afterError].filter(Boolean).join("; ") || (evidence ? undefined : "Browser state snapshot unavailable.");
  if (actionError) {
    const failure = new Error(actionError instanceof Error ? actionError.message : String(actionError));
    Object.assign(failure, { ...(evidence ? { mutationEvidence: evidence } : {}), ...(captureError ? { mutationCaptureError: captureError } : {}) });
    throw failure;
  }
  return { __browserMutation: true, value, ...(evidence ? { evidence } : {}), ...(captureError ? { captureError } : {}) };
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
    return withMutationEvidence(page, name, async () => {
      await contents.loadURL(url.toString());
      return { navigated: true, url: url.toString() };
    });
  }
  if (name === "browser_click") {
    const selector = JSON.stringify(String(args.selector || ""));
    return withMutationEvidence(page, name, () => contents.executeJavaScript(`(() => { const el = document.querySelector(${selector}); if (!el) throw new Error("Selector did not match an element"); el.scrollIntoView({ block: "center" }); el.click(); return { clicked: true, tag: el.tagName, text: (el.innerText || el.getAttribute("aria-label") || "").slice(0, 300) }; })()`));
  }
  if (name === "browser_fill") {
    const selector = JSON.stringify(String(args.selector || ""));
    const value = JSON.stringify(String(args.value ?? ""));
    return withMutationEvidence(page, name, () => contents.executeJavaScript(`(() => { const el = document.querySelector(${selector}); if (!el) throw new Error("Selector did not match an element"); if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement || el.isContentEditable)) throw new Error("Target is not an editable control"); el.focus(); if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) { const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")?.set; setter?.call(el, ${value}); } else el.textContent = ${value}; el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); return { filled: true, tag: el.tagName }; })()`));
  }
  throw new Error("Unknown browser tool");
}
