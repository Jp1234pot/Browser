import type { LlmConfig } from "@browser/shared";

export interface ModelTool { name: string; description?: string; input_schema: Record<string, unknown>; }
export interface ModelToolCall { id: string; name: string; arguments: Record<string, unknown>; }
export interface ModelTurn { assistantMessage: any; toolCalls: ModelToolCall[]; }

function endpoint(baseUrl: string, suffix: string) {
  const url = new URL(baseUrl);
  if (url.protocol !== "https:" && !["localhost", "127.0.0.1", "::1"].includes(url.hostname)) {
    throw new Error("LLM endpoint must use HTTPS (localhost is allowed for development)");
  }
  const root = url.toString().replace(/\/$/, "");
  if (root.endsWith(suffix)) return root;
  const path = suffix.startsWith("/v1/") && root.endsWith("/v1") ? suffix.slice(3) : suffix;
  return root + path;
}
async function streamEvents(response: Response, onData: (event: any) => void, signal: AbortSignal) {
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(`Provider returned HTTP ${response.status}: ${body.slice(0, 1200)}`);
  }
  if (!response.body) throw new Error("Provider response has no stream body");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const consume = (block: string) => {
    const data = block.split(/\r?\n/).filter(line => line.startsWith("data:")).map(line => line.slice(5).trim()).join("\n");
    if (!data || data === "[DONE]") return;
    let parsed: any;
    try { parsed = JSON.parse(data); } catch { return; }
    if (parsed.type === "error" || parsed.error) throw new Error(parsed.error?.message ?? parsed.message ?? "Provider stream failed");
    onData(parsed);
  };
  while (true) {
    if (signal.aborted) throw new Error("Request cancelled");
    const { done, value } = await reader.read();
    buffer += decoder.decode(value, { stream: !done });
    const blocks = buffer.split(/\r?\n\r?\n/);
    buffer = blocks.pop() ?? "";
    for (const block of blocks) consume(block);
    if (done) {
      if (buffer.trim()) consume(buffer);
      break;
    }
  }
}
async function openAiTurn(config: LlmConfig, messages: any[], tools: ModelTool[], signal: AbortSignal, onToken: (text: string) => void): Promise<ModelTurn> {
  const response = await fetch(endpoint(config.baseUrl, "/chat/completions"), {
    method: "POST", signal,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${config.apiKey}` },
    body: JSON.stringify({
      model: config.model, messages, stream: true,
      tools: tools.map(tool => ({ type: "function", function: { name: tool.name, description: tool.description, parameters: tool.input_schema } })),
      tool_choice: "auto"
    })
  });
  let content = "";
  const calls = new Map<number, { id: string; type: "function"; function: { name: string; arguments: string } }>();
  await streamEvents(response, event => {
    const delta = event.choices?.[0]?.delta;
    if (typeof delta?.content === "string") { content += delta.content; onToken(delta.content); }
    for (const item of delta?.tool_calls ?? []) {
      const current = calls.get(item.index) ?? { id: "", type: "function" as const, function: { name: "", arguments: "" } };
      if (item.id) current.id = item.id;
      if (item.function?.name) current.function.name += item.function.name;
      if (item.function?.arguments) current.function.arguments += item.function.arguments;
      calls.set(item.index, current);
    }
  }, signal);
  const toolCalls = [...calls.values()].map(call => {
    let args: Record<string, unknown> = {};
    try { args = JSON.parse(call.function.arguments || "{}"); } catch { throw new Error(`Model returned invalid JSON arguments for ${call.function.name}`); }
    return { id: call.id || crypto.randomUUID(), name: call.function.name, arguments: args };
  });
  return {
    assistantMessage: { role: "assistant", content: content || null, ...(toolCalls.length ? { tool_calls: toolCalls.map(call => ({ id: call.id, type: "function", function: { name: call.name, arguments: JSON.stringify(call.arguments) } })) } : {}) },
    toolCalls
  };
}

async function anthropicTurn(config: LlmConfig, messages: any[], tools: ModelTool[], signal: AbortSignal, onToken: (text: string) => void): Promise<ModelTurn> {
  const system = messages.find(message => message.role === "system")?.content;
  const response = await fetch(endpoint(config.baseUrl, "/v1/messages"), {
    method: "POST", signal,
    headers: { "Content-Type": "application/json", "x-api-key": config.apiKey, "anthropic-version": "2023-06-01" },
    body: JSON.stringify({
      model: config.model, max_tokens: 4096, stream: true, messages: messages.filter(message => message.role !== "system"), ...(system ? { system } : {}),
      tools: tools.map(tool => ({ name: tool.name, description: tool.description, input_schema: tool.input_schema }))
    })
  });
  const blocks = new Map<number, any>();
  let text = "";
  await streamEvents(response, event => {
    if (event.type === "content_block_start") blocks.set(event.index, { ...event.content_block, partial: "" });
    if (event.type === "content_block_delta") {
      const block = blocks.get(event.index);
      if (!block) return;
      if (event.delta?.type === "text_delta") { block.text = (block.text ?? "") + event.delta.text; text += event.delta.text; onToken(event.delta.text); }
      if (event.delta?.type === "input_json_delta") block.partial += event.delta.partial_json;
    }
  }, signal);
  const content = [...blocks.values()].map(block => {
    if (block.type === "tool_use") {
      try { block.input = block.partial ? JSON.parse(block.partial) : block.input ?? {}; }
      catch { throw new Error(`Model returned invalid JSON arguments for ${block.name}`); }
    }
    delete block.partial;
    return block;
  });
  const toolCalls = content.filter(block => block.type === "tool_use").map(block => ({ id: block.id, name: block.name, arguments: block.input ?? {} }));
  return { assistantMessage: { role: "assistant", content }, toolCalls };
}

export async function streamModelTurn(config: LlmConfig, messages: any[], tools: ModelTool[], signal: AbortSignal, onToken: (text: string) => void): Promise<ModelTurn> {
  return config.provider === "anthropic"
    ? anthropicTurn(config, messages, tools, signal, onToken)
    : openAiTurn(config, messages, tools, signal, onToken);
}

export interface LlmClient {
  streamTurn(messages: any[], tools: ModelTool[], signal: AbortSignal, onToken: (text: string) => void): Promise<ModelTurn>;
}
export function createLlmClient(config: LlmConfig): LlmClient {
  return {
    streamTurn: (messages, tools, signal, onToken) => config.provider === "anthropic"
      ? anthropicTurn(config, messages, tools, signal, onToken)
      : openAiTurn(config, messages, tools, signal, onToken)
  };
}
