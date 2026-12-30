import { isIP } from "node:net";
import type { McpRiskKind } from "@browser/shared";

export function matchesDomain(origin: string, rule: string) {
  try {
    const url = new URL(origin);
    const value = rule.replace(/^https?:\/\//, "").replace(/\/$/, "");
    if (value.startsWith("*.")) return url.hostname.endsWith(value.slice(1)) && url.hostname !== value.slice(2);
    return value.includes("://") ? url.origin === new URL(value).origin : url.hostname === value || url.host === value;
  } catch { return false; }
}

export function findDeniedOrigin(origins: string[], rules: string[]) {
  return origins.find(origin => rules.some(rule => matchesDomain(origin, rule)));
}

export function isDomainDenied(origin: string, rules: string[]) {
  return findDeniedOrigin([origin], rules) !== undefined;
}

const READ_ONLY_PLAYWRIGHT_TOOLS = new Set([
  "snapshot", "dom_snapshot", "screenshot", "get_visible_text", "get_page_title",
  "get_page_url", "wait_for", "count", "is_visible", "accessibility_snapshot"
]);

export function isWebMcpTool(name: string) {
  return /^webmcp[_:-]/i.test(name);
}

export function classifyMcpRisk(name: string, _annotations?: unknown): McpRiskKind {
  const value = name.toLowerCase();
  if (/(exec|execute|eval|python|shell|terminal|command|javascript|repl|run[_:-]?(code|script))/i.test(value)) return "code";
  if (isWebMcpTool(value)) return "write";
  if (/(upload|download|attach[_:-]?file|set[_:-]?input[_:-]?files|save[_:-]?file|write[_:-]?file|delete[_:-]?file|move[_:-]?file|copy[_:-]?file)/i.test(value)) return "file";
  if (/(auth|login|logout|credential|cookie|localstorage|sessionstorage|storage|token|password)/i.test(value)) return "auth";
  if (/(form[_:-]?submit|submit[_:-]?form|submit|send[_:-]?form)/i.test(value)) return "form";
  const playwrightName = value.startsWith("playwright:") ? value.slice("playwright:".length) :
    value.startsWith("browser_") ? value.slice("browser_".length) : "";
  if (playwrightName) return READ_ONLY_PLAYWRIGHT_TOOLS.has(playwrightName) ? "read" : "write";
  return "write";
}

export function riskRequiresPrompt(risk: McpRiskKind) {
  return risk !== "read";
}

export function withPlaywrightSafetyArgs(command: string, args: string[] = []) {
  const identity = [command, ...args].join(" ").toLowerCase();
  if (!/(?:@playwright\/mcp|playwright-mcp)/.test(identity)) return [...args];
  const safe = [...args];
  if (!safe.includes("--isolated")) safe.push("--isolated");
  if (!safe.includes("--no-webmcp")) safe.push("--no-webmcp");
  return safe;
}

export function isSafeNavigationUrl(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch { return false; }
}

export function isUnsafeMcpIpLiteral(value: string) {
  let hostname: string;
  try { hostname = new URL(value).hostname.replace(/^\\[|\\]$/g, "").toLowerCase(); }
  catch { return true; }
  if (isIP(hostname) === 4) {
    const [a, b] = hostname.split(".").map(Number);
    return a === 10 || a === 169 && b === 254 || a === 172 && b >= 16 && b <= 31 || a === 192 && b === 168;
  }
  if (isIP(hostname) === 6) {
    if (hostname === "::1") return false;
    return hostname === "::" || /^f[cd]/.test(hostname) || /^fe[89ab]/.test(hostname) || hostname.startsWith("::ffff:");
  }
  return false;
}
