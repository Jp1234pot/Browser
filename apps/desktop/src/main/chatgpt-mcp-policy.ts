const ALLOWED_ORIGINS = new Set(["http://localhost:6274", "http://127.0.0.1:6274", "https://chatgpt.com", "https://chat.openai.com"]);

export function isAllowedChatGPTHost(value: string | undefined) {
  if (!value || value.length > 128) return false;
  const match = /^(localhost|127\.0\.0\.1|\[::1\])(?::(\d{1,5}))?$/i.exec(value);
  if (!match) return false;
  if (!match[2]) return true;
  const port = Number(match[2]);
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}

export function isAllowedChatGPTOrigin(value: string | undefined) {
  return value === undefined || ALLOWED_ORIGINS.has(value);
}

export function isLoopbackAddress(value: string | undefined) {
  if (!value) return false;
  const address = value.toLowerCase().replace(/^::ffff:/, "");
  return address === "127.0.0.1" || address === "::1";
}

export function isAllowedChatGPTRequest(input: { host?: string; origin?: string; remoteAddress?: string }) {
  return isAllowedChatGPTHost(input.host)
    && isAllowedChatGPTOrigin(input.origin)
    && isLoopbackAddress(input.remoteAddress);
}

export function resolveChatGPTPort(value: string | undefined) {
  if (value === undefined || value === "") return 8765;
  if (!/^\d{1,5}$/.test(value)) throw new Error("BROWSER_CHATGPT_MCP_PORT must be an integer between 1024 and 65535.");
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("BROWSER_CHATGPT_MCP_PORT must be an integer between 1024 and 65535.");
  return port;
}
