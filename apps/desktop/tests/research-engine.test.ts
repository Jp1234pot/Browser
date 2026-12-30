import test from "node:test";
import assert from "node:assert/strict";
import { BrowserTabSearchProvider, extractReadableContent, extractStructuredData, HttpSearchProvider, validateJsonSchema } from "../src/main/research-engine.ts";

test("readable extraction preserves article structure, tables, links and source provenance", () => {
  const page = extractReadableContent({
    url: "https://example.com/story",
    title: "Research story",
    description: "A useful summary",
    canonicalUrl: "/canonical-story",
    language: "en",
    headings: [{ level: 1, text: "Main heading" }, { level: 2, text: "Details" }],
    text: "Lead paragraph.\n\nSupporting paragraph.",
    links: [{ text: "Source", url: "/source" }, { text: "Unsafe", url: "javascript:alert(1)" }],
    tables: [{ caption: "Results", headers: ["Name", "Score"], rows: [["Alpha", "9"]] }],
    metadata: { author: "Example Author", "og:type": "article" }
  }, "2026-12-30T00:00:00.000Z");
  assert.equal(page.title, "Research story");
  assert.deepEqual(page.headings.map(item => item.text), ["Main heading", "Details"]);
  assert.equal(page.links.length, 1);
  assert.equal(page.links[0].url, "https://example.com/source");
  assert.deepEqual(page.tables[0].rows[0], ["Alpha", "9"]);
  assert.equal(page.canonicalUrl, "https://example.com/canonical-story");
  assert.equal(page.provenance.sourceUrl, page.url);
  assert.equal(page.provenance.extractedAt, "2026-12-30T00:00:00.000Z");
});

test("malformed pages and unsafe URLs are handled without trusting broken links", () => {
  const page = extractReadableContent({
    url: "https://example.com/",
    links: [{ text: "bad", url: "javascript:alert(1)" }, { text: "good", url: "https://example.org/" }],
    headings: [{ level: 99, text: "Heading" }, { level: 2, text: "" }],
    tables: [{ rows: [["x".repeat(1500)]] }]
  });
  assert.equal(page.links.length, 1);
  assert.equal(page.headings[0].level, 6);
  assert.equal(page.headings.length, 1);
  assert.equal(page.tables[0].rows[0][0].length, 1000);
  assert.throws(() => extractReadableContent({ url: "file:///etc/passwd" }), /HTTP\(S\)/);
});

test("schema validation rejects missing, mistyped and additional properties", () => {
  const schema = {
    type: "object",
    properties: { name: { type: "string", minLength: 2 }, score: { type: "integer", minimum: 0, maximum: 10 } },
    required: ["name", "score"],
    additionalProperties: false
  };
  assert.equal(validateJsonSchema({ name: "Ada", score: 8 }, schema).valid, true);
  const invalid = validateJsonSchema({ name: "A", score: "high", extra: true }, schema);
  assert.equal(invalid.valid, false);
  assert.ok(invalid.errors.some(error => error.includes("minLength")));
  assert.ok(invalid.errors.some(error => error.includes("expected integer")));
  assert.ok(invalid.errors.some(error => error.includes("additional property")));
});

test("structured extraction rejects invalid data and retains citation URLs for valid evidence", () => {
  const schema = { type: "object", properties: { answer: { type: "string" } }, required: ["answer"], additionalProperties: false };
  assert.throws(() => extractStructuredData({ schema, data: {}, evidence: { sourceUrl: "https://example.com/article", text: "Evidence-backed" }, citations: [] }), (error: unknown) => {
    return error instanceof Error && "code" in error && error.code === "SCHEMA_VALIDATION_FAILED";
  });
  const result = extractStructuredData({
    schema,
    data: { answer: "Evidence-backed" },
    evidence: { sourceUrl: "https://example.com/article", text: "Evidence-backed. The article supports the answer." },
    citations: [{ id: "snippet-1", url: "https://example.com/article", snippet: "The article supports the answer." }]
  });
  assert.equal(result.citations[0].url, "https://example.com/article");
  assert.throws(() => extractStructuredData({ schema, data: { answer: "Evidence-backed" }, evidence: { sourceUrl: "https://example.com/article", text: "Different evidence." }, citations: [{ id: "bad", url: "https://example.com/article", snippet: "Fabricated snippet" }] }), /not present in the extracted evidence/);
});

test("HTTP and browser-tab search providers implement the same provider contract", async () => {
  const http = new HttpSearchProvider({
    id: "local-test",
    endpoint: "http://127.0.0.1:8080/search",
    fetcher: (async () => new Response(JSON.stringify({ results: [{ title: "A", url: "https://example.com/a", snippet: "Result A" }] }), { status: 200 })) as typeof fetch
  });
  assert.deepEqual(await http.search("alpha"), [{ title: "A", url: "https://example.com/a", snippet: "Result A", provider: "local-test" }]);
  const browser = new BrowserTabSearchProvider(async query => [{ title: query, url: "https://example.com/", snippet: "Browser result", provider: "browser-tab" }]);
  assert.equal((await browser.search("fallback"))[0].title, "fallback");
});
