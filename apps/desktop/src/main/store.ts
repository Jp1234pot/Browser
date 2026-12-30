import { app } from "electron";
import initSqlJs from "sql.js";
import type { Database } from "sql.js";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";

export interface StoredTab { id: string; title: string; url: string; position: number; }
export interface HistoryEntry { url: string; title: string; visitCount: number; lastVisited: number; }
export interface Bookmark { id: string; url: string; title: string; createdAt: number; }
export interface ClosedTab { id: string; title: string; url: string; closedAt: number; }
export interface Suggestion extends HistoryEntry { source: "history" | "bookmark"; bookmarked: boolean; }
let db: Database | undefined;
let filePath = "";

function database(): Database {
  if (!db) throw new Error("Browser database is not initialized");
  return db;
}
function persist() {
  const bytes = database().export();
  const temp = filePath + "." + process.pid + ".tmp";
  writeFileSync(temp, bytes, { mode: 0o600 });
  chmodSync(temp, 0o600);
  renameSync(temp, filePath);
}
function transaction(action: () => void) {
  const current = database();
  current.run("BEGIN IMMEDIATE");
  try { action(); current.run("COMMIT"); persist(); }
  catch (error) { current.run("ROLLBACK"); throw error; }
}
function rows<T>(sql: string, params: unknown[] = []): T[] {
  const statement = database().prepare(sql);
  try {
    statement.bind(params as never[]);
    const result: T[] = [];
    while (statement.step()) result.push(statement.getAsObject() as T);
    return result;
  } finally { statement.free(); }
}

export async function initializeStore() {
  const SQL = await initSqlJs({ locateFile: file => join(dirname(require.resolve("sql.js")), file) });
  filePath = join(app.getPath("userData"), "browser.sqlite");
  mkdirSync(dirname(filePath), { recursive: true });
  let bytes: Uint8Array | undefined;
  if (existsSync(filePath)) {
    try { bytes = new Uint8Array(readFileSync(filePath)); }
    catch (error) { throw error; }
  }
  try {
    db = bytes ? new SQL.Database(bytes) : new SQL.Database();
    const check = rows<{ integrity_check: string }>("PRAGMA integrity_check");
    if (check[0]?.integrity_check !== "ok") throw new Error("Database integrity check failed");
  } catch {
    db?.close();
    db = new SQL.Database();
    if (existsSync(filePath)) {
      const damaged = filePath + ".corrupt-" + Date.now();
      try { renameSync(filePath, damaged); } catch { /* Keep startup available if the damaged file cannot be moved. */ }
    }
  }
  database().run(`
    CREATE TABLE IF NOT EXISTS tabs (id TEXT PRIMARY KEY, title TEXT NOT NULL, url TEXT NOT NULL, position INTEGER NOT NULL, active INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS history (url TEXT PRIMARY KEY, title TEXT NOT NULL, visit_count INTEGER NOT NULL DEFAULT 1, last_visited INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS bookmarks (id TEXT PRIMARY KEY, url TEXT NOT NULL UNIQUE, title TEXT NOT NULL, created_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS closed_tabs (id TEXT PRIMARY KEY, title TEXT NOT NULL, url TEXT NOT NULL, closed_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS mcp_tool_permissions (server_id TEXT NOT NULL, tool_name TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL, PRIMARY KEY(server_id, tool_name));
    CREATE INDEX IF NOT EXISTS history_recent ON history(last_visited DESC);
    CREATE INDEX IF NOT EXISTS closed_recent ON closed_tabs(closed_at DESC);
  `);
  persist();
}
export function saveTabs(tabs: Array<{ id: string; title: string; url: string }>, activeId: string | null) {
  transaction(() => {
    database().run("DELETE FROM tabs");
    const statement = database().prepare("INSERT INTO tabs(id,title,url,position,active,updated_at) VALUES(?,?,?,?,?,?)");
    try {
      tabs.forEach((tab, position) => statement.run([tab.id, tab.title.slice(0, 500), tab.url.slice(0, 8192), position, tab.id === activeId ? 1 : 0, Date.now()]));
    } finally { statement.free(); }
  });
}
export function getOpenTabs(): { tabs: StoredTab[]; activeId: string | null } {
  const tabs = rows<StoredTab>("SELECT id,title,url,position FROM tabs ORDER BY position ASC");
  const active = rows<{ id: string }>("SELECT id FROM tabs WHERE active=1 LIMIT 1")[0];
  return { tabs, activeId: active?.id ?? tabs[0]?.id ?? null };
}
export function recordVisit(url: string, title: string) {
  if (!/^https?:\/\//i.test(url) || url.length > 8192) return;
  const now = Date.now();
  transaction(() => database().run(
    "INSERT INTO history(url,title,visit_count,last_visited) VALUES(?,?,1,?) ON CONFLICT(url) DO UPDATE SET title=excluded.title,visit_count=history.visit_count+1,last_visited=excluded.last_visited",
    [url, title.slice(0, 500) || url, now]
  ));
  transaction(() => database().run("DELETE FROM history WHERE url NOT IN (SELECT url FROM history ORDER BY last_visited DESC LIMIT 10000)"));
}
export function listHistory(query = "", limit = 100): HistoryEntry[] {
  const term = "%" + query.replace(/[\\%_]/g, "\\$&") + "%";
  return rows<HistoryEntry>("SELECT url,title,visit_count AS visitCount,last_visited AS lastVisited FROM history WHERE ?='' OR url LIKE ? ESCAPE '\\' OR title LIKE ? ESCAPE '\\' ORDER BY last_visited DESC LIMIT ?", [query, term, term, Math.max(1, Math.min(500, limit))]);
}
export function autocomplete(query: string, limit = 8): Suggestion[] {
  const term = "%" + query.replace(/[\\%_]/g, "\\$&") + "%";
  return rows<Suggestion>(`SELECT b.url,b.title,COALESCE(h.visit_count,0) AS visitCount,
    COALESCE(h.last_visited,b.created_at) AS lastVisited,'bookmark' AS source,1 AS bookmarked
    FROM bookmarks b LEFT JOIN history h ON h.url=b.url
    WHERE ?='' OR b.url LIKE ? ESCAPE '\\' OR b.title LIKE ? ESCAPE '\\'
    UNION ALL
    SELECT h.url,h.title,h.visit_count AS visitCount,h.last_visited AS lastVisited,'history' AS source,0 AS bookmarked
    FROM history h WHERE (?='' OR h.url LIKE ? ESCAPE '\\' OR h.title LIKE ? ESCAPE '\\')
      AND NOT EXISTS (SELECT 1 FROM bookmarks b WHERE b.url=h.url)
    ORDER BY bookmarked DESC,lastVisited DESC LIMIT ?`, [query, term, term, query, term, term, Math.max(1, Math.min(20, limit))]);
}
export function updateVisitTitle(url: string, title: string) { transaction(() => database().run("UPDATE history SET title=? WHERE url=?", [title.slice(0,500), url])); }
export function listBookmarks(): Bookmark[] {
  return rows<Bookmark>("SELECT id,url,title,created_at AS createdAt FROM bookmarks ORDER BY created_at DESC");
}
export function addBookmark(url: string, title: string): Bookmark {
  let parsed: URL;
  try { parsed = new URL(url); } catch { throw new Error("Bookmark URL is invalid"); }
  if (!["http:", "https:"].includes(parsed.protocol) || url.length > 8192) throw new Error("Only HTTP and HTTPS pages can be bookmarked");
  if ((rows<{ count: number }>("SELECT COUNT(*) AS count FROM bookmarks WHERE url=?", [url])[0]?.count ?? 0) === 0 && (rows<{ count: number }>("SELECT COUNT(*) AS count FROM bookmarks")[0]?.count ?? 0) >= 2000) throw new Error("Bookmark limit reached");
  const id = randomUUID(), createdAt = Date.now();
  transaction(() => database().run("INSERT INTO bookmarks(id,url,title,created_at) VALUES(?,?,?,?) ON CONFLICT(url) DO UPDATE SET title=excluded.title", [id,url,title.slice(0,500),createdAt]));
  return rows<Bookmark>("SELECT id,url,title,created_at AS createdAt FROM bookmarks WHERE url=?", [url])[0];
}
export function removeBookmark(id: string) { transaction(() => database().run("DELETE FROM bookmarks WHERE id=?", [id])); }
export function closeTab(tab: { id: string; title: string; url: string }, max = 25): string[] {
  let evicted: string[] = [];
  transaction(() => {
    database().run("INSERT INTO closed_tabs(id,title,url,closed_at) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET title=excluded.title,url=excluded.url,closed_at=excluded.closed_at", [tab.id,tab.title.slice(0,500),tab.url.slice(0,8192),Date.now()]);
    database().run("DELETE FROM tabs WHERE id=?", [tab.id]);
    evicted = rows<{id:string}>("SELECT id FROM closed_tabs ORDER BY closed_at DESC LIMIT -1 OFFSET ?", [max]).map(item => item.id);
    if (evicted.length) {
      const statement = database().prepare("DELETE FROM closed_tabs WHERE id=?");
      try { for (const id of evicted) statement.run([id]); } finally { statement.free(); }
    }
  });
  return evicted;
}
export function listClosedTabs(): ClosedTab[] {
  return rows<ClosedTab>("SELECT id,title,url,closed_at AS closedAt FROM closed_tabs ORDER BY closed_at DESC LIMIT 25");
}
export function takeClosedTab(id?: string): ClosedTab | undefined {
  const item = id ? rows<ClosedTab>("SELECT id,title,url,closed_at AS closedAt FROM closed_tabs WHERE id=?", [id])[0] : listClosedTabs()[0];
  if (!item) return undefined;
  transaction(() => database().run("DELETE FROM closed_tabs WHERE id=?", [item.id]));
  return item;
}
export function isMcpToolEnabled(serverId: string, toolName: string): boolean {
  return rows<{enabled:number}>("SELECT enabled FROM mcp_tool_permissions WHERE server_id=? AND tool_name=?", [serverId,toolName])[0]?.enabled === 1;
}
export function setMcpToolEnabled(serverId: string, toolName: string, enabled: boolean) {
  transaction(() => database().run("INSERT INTO mcp_tool_permissions(server_id,tool_name,enabled,updated_at) VALUES(?,?,?,?) ON CONFLICT(server_id,tool_name) DO UPDATE SET enabled=excluded.enabled,updated_at=excluded.updated_at", [serverId,toolName,enabled ? 1 : 0,Date.now()]));
}
export function shutdownStore() { if (db) { persist(); db.close(); db = undefined; } }
