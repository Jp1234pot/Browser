import { App, PostMessageTransport } from "@modelcontextprotocol/ext-apps";

type Workspace = { tabs?: Array<{ id: string; title: string; url: string; loading?: boolean }>; activeTabId?: string | null };
const app = new App({ name: "Browser", version: "0.1.0" });
const root = document.getElementById("app");
if (!root) throw new Error("Browser app root is missing.");

root.innerHTML = [
  '<main class="shell">',
  '<header><div><strong>Browser</strong><span id="connection">Connecting…</span></div><button id="refresh" type="button">Refresh</button></header>',
  '<form id="address-form"><input id="address" type="url" placeholder="https://example.com" aria-label="Address"><button>Go</button></form>',
  '<form id="search-form"><input id="query" type="search" placeholder="Search the web" aria-label="Search query"><button>Search</button></form>',
  '<nav id="tabs" aria-label="Browser tabs"></nav>',
  '<section class="page"><div class="page-head"><strong id="page-title">No page selected</strong><span id="page-url"></span></div><pre id="output">Use Search or enter a URL to begin.</pre></section>',
  '<details><summary>Page controls</summary>',
  '<div class="controls"><button id="read" type="button">Read page</button><button id="snapshot" type="button">Inspect page</button></div>',
  '<form id="click-form"><input id="selector" placeholder="CSS selector" aria-label="CSS selector"><button>Click element</button></form>',
  '<form id="fill-form"><input id="fill-selector" placeholder="CSS selector" aria-label="Input selector"><input id="fill-value" placeholder="Text to enter" aria-label="Text to enter"><button>Fill field</button></form>',
  '</details><p id="message" role="status"></p></main>'
].join("");

const byId = (id: string) => document.getElementById(id) as HTMLElement;
const output = byId("output");
const message = byId("message");
const connection = byId("connection");
const address = byId("address") as HTMLInputElement;
const query = byId("query") as HTMLInputElement;

function show(value: unknown) {
  output.textContent = typeof value === "string" ? value : JSON.stringify(value, null, 2) ?? String(value);
}
function showError(error: unknown) {
  message.textContent = error instanceof Error ? error.message : String(error);
}
function pageFromResult(value: unknown) {
  if (!value || typeof value !== "object") return value;
  const item = value as Record<string, unknown>;
  if (item.page && typeof item.page === "object") {
    const page = item.page as Record<string, unknown>;
    try { return JSON.parse(String(page.content ?? "")); } catch { return page.content ?? item; }
  }
  return value;
}
function renderWorkspace(value: Workspace) {
  const tabs = Array.isArray(value.tabs) ? value.tabs : [];
  const container = byId("tabs");
  container.replaceChildren();
  for (const tab of tabs) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = (tab.loading ? "◌ " : "") + (tab.title || "Untitled");
    button.title = tab.url;
    button.className = tab.id === value.activeTabId ? "selected" : "";
    button.addEventListener("click", async () => {
      try {
        const result = await app.callServerTool({ name: "browser_manage_tabs", arguments: { action: "switch", tabId: tab.id } });
        show(result.structuredContent ?? result.content);
        await refresh();
      } catch (error) { showError(error); }
    });
    container.append(button);
  }
  const active = tabs.find(tab => tab.id === value.activeTabId) ?? tabs[0];
  byId("page-title").textContent = active?.title || "No page selected";
  byId("page-url").textContent = active?.url || "";
  if (active?.url) address.value = active.url;
  if (!tabs.length) show("No isolated ChatGPT browser tab yet. Search or navigate to create one.");
}
async function refresh() {
  const result = await app.callServerTool({ name: "browser_get_workspace", arguments: {} });
  const value = result.structuredContent as Workspace | undefined;
  if (value) renderWorkspace(value);
  else show(result.content);
}
async function run(name: string, args: Record<string, unknown>, display = true) {
  message.textContent = "Working…";
  try {
    const result = await app.callServerTool({ name, arguments: args });
    if (display) show(pageFromResult(result.structuredContent ?? result.content));
    message.textContent = "";
    await refresh();
    return result.structuredContent;
  } catch (error) {
    showError(error);
    throw error;
  }
}

byId("refresh").addEventListener("click", () => void refresh().catch(showError));
byId("search-form").addEventListener("submit", event => {
  event.preventDefault();
  if (query.value.trim()) void run("browser_search", { query: query.value.trim() });
});
byId("address-form").addEventListener("submit", event => {
  event.preventDefault();
  if (address.value.trim()) void run("browser_navigate", { url: address.value.trim() });
});
byId("read").addEventListener("click", () => void run("browser_extract_page", { maxChars: 16000 }));
byId("snapshot").addEventListener("click", () => void run("browser_snapshot", { maxNodes: 250, includeText: true }));
byId("click-form").addEventListener("submit", event => {
  event.preventDefault();
  const selector = (byId("selector") as HTMLInputElement).value.trim();
  if (selector) void run("browser_click", { selector });
});
byId("fill-form").addEventListener("submit", event => {
  event.preventDefault();
  const selector = (byId("fill-selector") as HTMLInputElement).value.trim();
  const value = (byId("fill-value") as HTMLInputElement).value;
  if (selector) void run("browser_fill", { selector, value });
});

app.ontoolresult = result => {
  const value = result.structuredContent as Workspace | undefined;
  if (value?.tabs) renderWorkspace(value);
  else if (result.structuredContent) show(pageFromResult(result.structuredContent));
};
app.onhostcontextchanged = context => {
  document.documentElement.dataset.theme = context.theme ?? "light";
};
app.onteardown = async () => ({});
void app.connect(new PostMessageTransport(window.parent, window.parent))
  .then(async () => {
    connection.textContent = "Connected";
    await refresh();
  })
  .catch(error => {
    connection.textContent = "Offline";
    showError(error);
  });
