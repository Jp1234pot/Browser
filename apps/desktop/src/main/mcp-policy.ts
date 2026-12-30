import type { McpPrimitive, McpRiskKind } from "@browser/shared";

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

export function classifyMcpRisk(name: string, annotations?: McpPrimitive["annotations"]): McpRiskKind {
  const value = name.toLowerCase();
  if (/(exec|execute|eval|python|shell|terminal|command|javascript|repl|run[_:-]?(code|script))/i.test(value) || (value.startsWith("playwright:") && /evaluate|execute|eval/i.test(value))) return "code";
  if (/(upload|download|attach[_:-]?file|set[_:-]?input[_:-]?files|save[_:-]?file|write[_:-]?file|delete[_:-]?file|move[_:-]?file|copy[_:-]?file)/i.test(value)) return "file";
  if (/(auth|login|logout|credential|cookie|localstorage|sessionstorage|storage|token|password)/i.test(value)) return "auth";
  if (/(form[_:-]?submit|submit[_:-]?form|submit|send[_:-]?form)/i.test(value)) return "form";
  if (value.startsWith("playwright:")) {
    const action = value.slice("playwright:".length);
    if (/^(screenshot|snapshot|dom[_:-]?snapshot|text[_:-]?content|get[_:-]?title|get[_:-]?url|inspect|wait[_:-]?for|count|is[_:-]?visible)$/.test(action)) return "read";
    return "write";
  }
  return annotations?.readOnlyHint === true && annotations.destructiveHint !== true ? "read" : "write";
}

export function riskRequiresPrompt(risk: McpRiskKind) {
  return risk !== "read";
}
