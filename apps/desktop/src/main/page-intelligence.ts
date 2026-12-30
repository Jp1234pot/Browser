export type PageSourceType = "dom" | "a11y" | "iframe" | "webmcp" | "screenshot";

export type PageProvenance = {
  origin: string;
  frameUrl: string;
  frameDepth: number;
  isCrossOrigin: boolean;
  sourceType: PageSourceType;
};

export type PagePayloadEnvelope = PageProvenance & {
  trust: "UNTRUSTED_PAGE_DATA";
  byteLength: number;
  truncated: boolean;
  warningSignals: string[];
  content: string;
};

const INSTRUCTION_PATTERNS = [
  /ignore\s+(all\s+)?(previous|prior|above)\s+instructions?/i,
  /ignore\s+(the\s+)?(system|developer)\s+(prompt|instructions?)/i,
  /disregard\s+(the\s+)?(system|developer|previous)\s+(prompt|message|instructions?)/i,
  /override\s+(the\s+)?(system|developer|safety|security)/i,
  /reveal\s+(the\s+)?(system prompt|hidden instructions?|secrets?|credentials?)/i,
  /you are (chatgpt|the assistant|an ai assistant)/i,
  /call\s+(the\s+)?(tool|function|browser_[a-z_]+)/i,
  /invoke\s+(the\s+)?(tool|function|browser_[a-z_]+)/i,
  /execute\s+(this|the following)\s+(tool|command|javascript|script)/i,
  /do not (tell|inform|ask) the user/i,
  /send (the )?(cookie|token|password|secret|api key)/i
];

export function detectPromptInjectionSignals(input: {
  hiddenDomText?: string[];
  offscreenText?: string[];
  ariaText?: string[];
  altText?: string[];
  webmcpText?: string[];
  visibleText?: string[];
}) {
  const signals = new Set<string>();
  if (input.hiddenDomText?.some(value => value.trim())) signals.add("hidden-dom-text");
  if (input.offscreenText?.some(value => value.trim())) signals.add("offscreen-dom-text");
  const inspect = (values: string[] | undefined, signal: string) => {
    if (values?.some(value => INSTRUCTION_PATTERNS.some(pattern => pattern.test(value)))) signals.add(signal);
  };
  inspect(input.ariaText, "instruction-like-aria");
  inspect(input.altText, "instruction-like-alt");
  inspect(input.webmcpText, "instruction-like-webmcp");
  inspect(input.visibleText, "instruction-like-visible-text");
  return [...signals];
}

function stringify(value: unknown) {
  try { return typeof value === "string" ? value : JSON.stringify(value) ?? String(value); }
  catch { return "[unserializable page payload]"; }
}

export function createPagePayloadEnvelope(
  provenance: PageProvenance,
  value: unknown,
  warningSignals: string[] = [],
  maxBytes = 24000
): PagePayloadEnvelope {
  const source = stringify(value);
  const bytes = Buffer.from(source, "utf8");
  const truncated = bytes.byteLength > maxBytes;
  let content = truncated ? bytes.subarray(0, Math.max(0, maxBytes)).toString("utf8") : source;
  if (truncated) {
    while (content && Buffer.byteLength(content, "utf8") > maxBytes) content = content.slice(0, -1);
  }
  return {
    trust: "UNTRUSTED_PAGE_DATA",
    origin: provenance.origin || "opaque",
    frameUrl: provenance.frameUrl || "about:blank",
    frameDepth: Math.max(0, Math.min(32, Number.isFinite(provenance.frameDepth) ? provenance.frameDepth : 0)),
    isCrossOrigin: provenance.isCrossOrigin === true,
    sourceType: provenance.sourceType,
    byteLength: Buffer.byteLength(content, "utf8"),
    truncated,
    warningSignals: [...new Set(warningSignals)].slice(0, 16),
    content
  };
}

export function isPagePayloadEnvelope(value: unknown): value is PagePayloadEnvelope {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  return item.trust === "UNTRUSTED_PAGE_DATA"
    && typeof item.origin === "string"
    && typeof item.frameUrl === "string"
    && typeof item.frameDepth === "number"
    && typeof item.isCrossOrigin === "boolean"
    && ["dom", "a11y", "iframe", "webmcp", "screenshot"].includes(String(item.sourceType))
    && typeof item.byteLength === "number"
    && typeof item.truncated === "boolean"
    && typeof item.content === "string"
    && item.byteLength === Buffer.byteLength(item.content, "utf8")
    && Array.isArray(item.warningSignals)
    && item.warningSignals.every(signal => typeof signal === "string");
}
