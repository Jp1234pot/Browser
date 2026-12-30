type Message = Record<string, any>;

function toolCalls(message: Message): Array<{ id: string; format: "openai" | "anthropic" }> {
  if (message.role !== "assistant") return [];
  const calls: Array<{ id: string; format: "openai" | "anthropic" }> = [];
  if (Array.isArray(message.tool_calls)) {
    for (const call of message.tool_calls) if (typeof call?.id === "string" && call.id) calls.push({ id: call.id, format: "openai" });
  }
  if (Array.isArray(message.content)) {
    for (const block of message.content) if (block?.type === "tool_use" && typeof block.id === "string" && block.id) calls.push({ id: block.id, format: "anthropic" });
  }
  return calls;
}

function toolResults(message: Message): string[] {
  const ids: string[] = [];
  if (message.role === "tool" && typeof message.tool_call_id === "string") ids.push(message.tool_call_id);
  if (Array.isArray(message.content)) {
    for (const block of message.content) if (block?.type === "tool_result" && typeof block.tool_use_id === "string") ids.push(block.tool_use_id);
  }
  return ids;
}

function isToolResultMessage(message: Message) {
  return message.role === "tool" || toolResults(message).length > 0;
}

function missingResult(id: string, format: "openai" | "anthropic"): Message {
  const content = "Tool call was interrupted before a result was recorded. Re-inspect the current page and state before retrying.";
  return format === "openai"
    ? { role: "tool", tool_call_id: id, content: "[Interrupted] " + content }
    : { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "[Interrupted] " + content, is_error: true }] };
}

export function repairToolHistory(messages: Message[], maxMessages = 60): Message[] {
  const normalized: Message[] = [];
  let pending = new Map<string, "openai" | "anthropic">();
  const flush = () => {
    for (const [id, format] of pending) normalized.push(missingResult(id, format));
    pending = new Map();
  };

  for (const message of messages) {
    if (!isToolResultMessage(message) && pending.size) flush();
    normalized.push(message);
    for (const id of toolResults(message)) pending.delete(id);
    for (const call of toolCalls(message)) pending.set(call.id, call.format);
  }
  if (pending.size) flush();

  if (normalized.length <= maxMessages + 1) {
    messages.splice(0, messages.length, ...normalized);
    return messages;
  }

  const target = normalized.length - maxMessages;
  const open = new Map<string, "openai" | "anthropic">();
  let boundary = normalized.length;
  for (let index = 1; index < normalized.length; index++) {
    const message = normalized[index];
    if (index >= target && open.size === 0 && !isToolResultMessage(message)) {
      boundary = index;
      break;
    }
    for (const id of toolResults(message)) open.delete(id);
    for (const call of toolCalls(message)) open.set(call.id, call.format);
  }
  if (boundary > 1 && boundary < normalized.length) normalized.splice(1, boundary - 1);
  messages.splice(0, messages.length, ...normalized);
  return messages;
}
