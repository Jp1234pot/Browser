import { createPinnedMcpFetch } from "./mcp-http-fetch.ts";

export type SearchResult = {
  title: string;
  url: string;
  snippet: string;
  provider: string;
};

export interface SearchProvider {
  readonly id: string;
  search(query: string, signal?: AbortSignal): Promise<SearchResult[]>;
}

export type HttpSearchProviderOptions = {
  id: string;
  endpoint: string;
  method?: "GET" | "POST";
  queryParam?: string;
  headers?: Record<string, string>;
  mapResults?: (payload: unknown) => SearchResult[];
  fetcher?: typeof fetch;
};

function safeHttpUrl(value: string) {
  const url = new URL(value);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.hash) throw new TypeError("Search endpoint and result URLs must be credential-free HTTP(S) URLs.");
  if (url.protocol !== "https:" && !["localhost", "127.0.0.1", "::1"].includes(url.hostname)) throw new TypeError("Configured remote search endpoints must use HTTPS.");
  return url;
}

function defaultResults(payload: unknown, provider: string): SearchResult[] {
  const source = payload && typeof payload === "object" ? payload as Record<string, unknown> : {};
  const values = Array.isArray(source.results) ? source.results : Array.isArray(source.web) ? source.web : [];
  return values.slice(0, 30).flatMap(value => {
    if (!value || typeof value !== "object") return [];
    const item = value as Record<string, unknown>;
    const rawUrl = String(item.url ?? item.link ?? "");
    try {
      const url = safeHttpUrl(rawUrl).toString();
      return [{ title: String(item.title ?? "").slice(0, 500), url, snippet: String(item.snippet ?? item.description ?? "").slice(0, 2000), provider }];
    } catch { return []; }
  });
}

export class HttpSearchProvider implements SearchProvider {
  readonly id: string;
  private readonly endpoint: URL;
  private readonly method: "GET" | "POST";
  private readonly queryParam: string;
  private readonly headers: Record<string, string>;
  private readonly mapResults: (payload: unknown) => SearchResult[];
  private readonly fetcher: typeof fetch;

  constructor(options: HttpSearchProviderOptions) {
    if (!options.id.trim() || options.id.length > 100) throw new TypeError("Search provider id is invalid.");
    this.id = options.id;
    this.endpoint = safeHttpUrl(options.endpoint);
    this.method = options.method ?? "GET";
    this.queryParam = options.queryParam ?? "q";
    this.headers = { ...options.headers };
    this.mapResults = options.mapResults ?? (payload => defaultResults(payload, this.id));
    this.fetcher = options.fetcher ?? createPinnedMcpFetch(this.endpoint);
  }

  async search(query: string, signal?: AbortSignal) {
    if (!query.trim() || query.length > 2000) throw new TypeError("Search query must contain 1 to 2000 characters.");
    const url = new URL(this.endpoint);
    const headers: Record<string, string> = { ...this.headers, accept: "application/json" };
    const init: RequestInit = { method: this.method, headers, signal, redirect: "error" };
    if (this.method === "GET") url.searchParams.set(this.queryParam, query);
    else {
      headers["content-type"] = "application/json";
      init.body = JSON.stringify({ [this.queryParam]: query });
    }
    const response = await this.fetcher(url, init);
    if (!response.ok) throw new Error(`Search provider ${this.id} returned HTTP ${response.status}.`);
    const payload = await response.json() as unknown;
    return this.mapResults(payload).slice(0, 30).map(item => ({ ...item, provider: this.id }));
  }
}

export class BrowserTabSearchProvider implements SearchProvider {
  readonly id = "browser-tab";
  private readonly searchInTab: (query: string, signal?: AbortSignal) => Promise<SearchResult[]>;
  constructor(searchInTab: (query: string, signal?: AbortSignal) => Promise<SearchResult[]>) { this.searchInTab = searchInTab; }
  search(query: string, signal?: AbortSignal) {
    if (!query.trim() || query.length > 2000) throw new TypeError("Search query must contain 1 to 2000 characters.");
    return this.searchInTab(query, signal);
  }
}

export type ExtractedLink = { text: string; url: string; rel?: string };
export type ExtractedTable = { caption: string; headers: string[]; rows: string[][] };
export type ReadablePage = {
  url: string;
  title: string;
  description: string;
  canonicalUrl: string;
  language: string;
  headings: Array<{ level: number; text: string }>;
  text: string;
  links: ExtractedLink[];
  tables: ExtractedTable[];
  metadata: Record<string, string>;
  provenance: { sourceUrl: string; extractedAt: string; extractor: "browser-readable-v1" };
};

function normalizeText(value: unknown, max = 12000) {
  return String(value ?? "").split(String.fromCharCode(0)).join("").replace(/[ \t\r]+/g, " ").replace(/\n{3,}/g, "\n\n").trim().slice(0, max);
}

export function extractReadableContent(input: {
  url: string;
  title?: string;
  description?: string;
  canonicalUrl?: string;
  language?: string;
  headings?: Array<{ level: number; text: string }>;
  text?: string;
  links?: Array<{ text: string; url: string; rel?: string }>;
  tables?: Array<{ caption?: string; headers?: string[]; rows?: string[][] }>;
  metadata?: Record<string, string>;
}, extractedAt = new Date().toISOString()): ReadablePage {
  const sourceUrl = safeHttpUrl(input.url).toString();
  const validLink = (value: string) => {
    try { return safeHttpUrl(new URL(value, sourceUrl).toString()).toString(); } catch { return null; }
  };
  const metadata: Record<string, string> = {};
  for (const [key, value] of Object.entries(input.metadata ?? {}).slice(0, 100)) {
    if (/^(?:javascript|data):/i.test(key)) continue;
    metadata[normalizeText(key, 200)] = normalizeText(value, 2000);
  }
  const headings = (input.headings ?? []).slice(0, 200).map(item => ({ level: Math.max(1, Math.min(6, Math.trunc(item.level))), text: normalizeText(item.text, 500) })).filter(item => item.text);
  const links = (input.links ?? []).slice(0, 500).flatMap(item => {
    const url = validLink(item.url);
    return url ? [{ text: normalizeText(item.text, 500), url, ...(item.rel ? { rel: normalizeText(item.rel, 100) } : {}) }] : [];
  });
  const tables = (input.tables ?? []).slice(0, 100).map(table => ({
    caption: normalizeText(table.caption, 500),
    headers: (table.headers ?? []).slice(0, 50).map(value => normalizeText(value, 300)),
    rows: (table.rows ?? []).slice(0, 500).map(row => row.slice(0, 50).map(value => normalizeText(value, 1000)))
  }));
  const canonicalUrl = input.canonicalUrl ? validLink(input.canonicalUrl) ?? sourceUrl : sourceUrl;
  return {
    url: sourceUrl,
    title: normalizeText(input.title, 1000),
    description: normalizeText(input.description, 2000),
    canonicalUrl,
    language: normalizeText(input.language, 100),
    headings,
    text: normalizeText(input.text, 100000),
    links,
    tables,
    metadata,
    provenance: { sourceUrl, extractedAt, extractor: "browser-readable-v1" }
  };
}

export type EvidenceCitation = { id: string; url: string; snippet: string };
export type StructuredExtraction = { data: unknown; citations: EvidenceCitation[] };

function validateValue(value: unknown, schema: Record<string, unknown>, path: string, errors: string[], depth: number) {
  if (depth > 12) { errors.push(`${path}: schema nesting exceeds 12 levels.`); return; }
  const type = schema.type;
  const actual = value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
  if (typeof type === "string" && type !== actual && !(type === "integer" && typeof value === "number" && Number.isInteger(value))) {
    errors.push(`${path}: expected ${type}, received ${actual}.`); return;
  }
  if (Object.prototype.hasOwnProperty.call(schema, "const") && value !== schema.const) errors.push(`${path}: value does not match const.`);
  if (Array.isArray(schema.enum) && !schema.enum.some(item => JSON.stringify(item) === JSON.stringify(value))) errors.push(`${path}: value is not in enum.`);
  if (typeof value === "string") {
    if (typeof schema.minLength === "number" && value.length < schema.minLength) errors.push(`${path}: string is shorter than minLength.`);
    if (typeof schema.maxLength === "number" && value.length > schema.maxLength) errors.push(`${path}: string exceeds maxLength.`);
    if (typeof schema.pattern === "string") {
      try { if (!new RegExp(schema.pattern).test(value)) errors.push(`${path}: string does not match pattern.`); }
      catch { errors.push(`${path}: schema pattern is invalid.`); }
    }
    if (schema.format === "uri") { try { safeHttpUrl(value); } catch { errors.push(`${path}: expected an HTTP(S) URI.`); } }
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) errors.push(`${path}: number must be finite.`);
    if (typeof schema.minimum === "number" && value < schema.minimum) errors.push(`${path}: number is below minimum.`);
    if (typeof schema.maximum === "number" && value > schema.maximum) errors.push(`${path}: number exceeds maximum.`);
  }
  if (Array.isArray(value)) {
    if (typeof schema.minItems === "number" && value.length < schema.minItems) errors.push(`${path}: array has fewer than minItems.`);
    if (typeof schema.maxItems === "number" && value.length > schema.maxItems) errors.push(`${path}: array exceeds maxItems.`);
    if (schema.items && typeof schema.items === "object") value.forEach((item, index) => validateValue(item, schema.items as Record<string, unknown>, `${path}[${index}]`, errors, depth + 1));
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const properties = schema.properties && typeof schema.properties === "object" ? schema.properties as Record<string, unknown> : {};
    const required = Array.isArray(schema.required) ? schema.required.filter((item): item is string => typeof item === "string") : [];
    for (const key of required) if (!Object.prototype.hasOwnProperty.call(value, key)) errors.push(`${path}.${key}: required property is missing.`);
    for (const [key, item] of Object.entries(value)) {
      if (!Object.prototype.hasOwnProperty.call(properties, key)) {
        if (schema.additionalProperties === false) errors.push(`${path}.${key}: additional property is not allowed.`);
      } else if (properties[key] && typeof properties[key] === "object") validateValue(item, properties[key] as Record<string, unknown>, `${path}.${key}`, errors, depth + 1);
    }
  }
}

function assertSupportedSchema(schema: unknown, depth = 0): asserts schema is Record<string, unknown> {
  if (!schema || typeof schema !== "object" || Array.isArray(schema) || depth > 12) throw new TypeError("JSON schema nodes must be objects with a maximum depth of 12.");
  const source = schema as Record<string, unknown>;
  const allowed = new Set(["type", "properties", "required", "additionalProperties", "items", "enum", "const", "minimum", "maximum", "minLength", "maxLength", "minItems", "maxItems", "pattern", "format"]);
  for (const key of Object.keys(source)) if (!allowed.has(key)) throw new TypeError("Unsupported JSON schema keyword: " + key);
  if (source.type !== undefined && !["object", "array", "string", "number", "integer", "boolean", "null"].includes(String(source.type))) throw new TypeError("Unsupported JSON schema type.");
  if (source.properties !== undefined) {
    if (!source.properties || typeof source.properties !== "object" || Array.isArray(source.properties) || Object.keys(source.properties).length > 100) throw new TypeError("JSON schema properties must be an object with at most 100 keys.");
    for (const child of Object.values(source.properties)) assertSupportedSchema(child, depth + 1);
  }
  if (source.items !== undefined) assertSupportedSchema(source.items, depth + 1);
  if (source.required !== undefined && (!Array.isArray(source.required) || source.required.some(item => typeof item !== "string"))) throw new TypeError("JSON schema required must be an array of property names.");
  if (source.enum !== undefined && (!Array.isArray(source.enum) || source.enum.length > 100)) throw new TypeError("JSON schema enum must contain at most 100 values.");
  if (source.additionalProperties !== undefined && typeof source.additionalProperties !== "boolean") throw new TypeError("Only boolean additionalProperties is supported.");
  if (source.pattern !== undefined) {
    if (typeof source.pattern !== "string" || source.pattern.length > 500) throw new TypeError("JSON schema pattern is invalid or too long.");
    try { new RegExp(source.pattern); } catch { throw new TypeError("JSON schema pattern is invalid."); }
  }
  if (source.format !== undefined && source.format !== "uri") throw new TypeError("Only the uri string format is supported.");
}

export function validateJsonSchema(value: unknown, schema: unknown) {
  assertSupportedSchema(schema);
  const source = schema as Record<string, unknown>;
  if (JSON.stringify(source).length > 32000) throw new TypeError("JSON schema exceeds the 32 KB limit.");
  const errors: string[] = [];
  validateValue(value, source, "$", errors, 0);
  return { valid: errors.length === 0, errors: errors.slice(0, 100) };
}

export function extractStructuredData(input: {
  schema: unknown;
  data: unknown;
  evidence: { sourceUrl: string; text: string };
  citations: EvidenceCitation[];
}): StructuredExtraction {
  const result = validateJsonSchema(input.data, input.schema);
  if (!result.valid) throw Object.assign(new Error("Structured extraction failed JSON schema validation: " + result.errors.join("; ")), { code: "SCHEMA_VALIDATION_FAILED", validationErrors: result.errors });
  if (!input.evidence || typeof input.evidence.text !== "string" || input.evidence.text.length > 200000 || !input.evidence.text.trim()) throw new TypeError("Structured extraction requires bounded extracted page evidence.");
  const sourceUrl = safeHttpUrl(input.evidence.sourceUrl).toString();
  if (!Array.isArray(input.citations) || input.citations.length > 200) throw new TypeError("Structured extraction citations must be an array of at most 200 items.");
  const seen = new Set<string>();
  const evidenceText = input.evidence.text.toLowerCase();
  const citations = input.citations.map((citation, index) => {
    if (!citation || typeof citation.id !== "string" || !citation.id.trim() || typeof citation.snippet !== "string" || !citation.snippet.trim()) throw new TypeError(`Citation ${index} is malformed.`);
    const url = safeHttpUrl(citation.url).toString();
    if (url !== sourceUrl && !input.evidence.text.includes(url)) throw new TypeError(`Citation ${index} does not reference the extracted source or a URL present in its evidence.`);
    const snippet = citation.snippet.slice(0, 2000);
    if (!evidenceText.includes(snippet.toLowerCase())) throw new TypeError(`Citation ${index} snippet is not present in the extracted evidence.`);
    if (seen.has(citation.id)) throw new TypeError(`Citation id ${citation.id} is duplicated.`);
    seen.add(citation.id);
    return { id: citation.id.slice(0, 100), url, snippet };
  });
  return { data: input.data, citations };
}
