# Browser

Browser is a desktop AI browser built with Electron, TypeScript and React. It combines ordinary tabbed browsing with a built-in AI agent that can research pages and operate in a separate, isolated Agent tab.

The built-in agent can connect to external Model Context Protocol (MCP) servers and use their tools. Browser is therefore an **MCP client** in its normal operating mode. An optional, loopback-only MCP bridge can also expose the isolated Agent tab to an external MCP client such as ChatGPT. This additional server interface is opt-in and does not expose ordinary Browser tabs.

## Why Browser?

Most AI browser workflows either give an agent broad access to the user's active browser session or require a separate browser automation stack. Browser keeps the desktop browser and agent in one Electron application while separating the agent's temporary browsing session from the user's normal tabs.

The design aims to provide:
- A familiar desktop browser with persistent tabs.
- A built-in agent that can use browser tools and connected MCP tools.
- An isolated Agent tab with separate cookies and storage.
- Explicit approval for consequential navigation and page mutations.
- A private local MCP bridge for external agents, without exposing ordinary tabs.

## Quick start

### Requirements

- Node.js 20.19+ or 22.12+
- npm 10+
- Windows, macOS, or Linux desktop environment supported by Electron

### Run the desktop app

```sh
npm install
npm run dev
```

The command starts the Vite renderer and Electron main process. A Browser window should open with the browser controls across the top, the current web page in the main area, and the Assistant sidebar on the right.

### Try a basic workflow

1. Open a website from the address bar.
2. Open the Assistant sidebar and configure an LLM provider in Assistant settings.
3. Ask the agent to summarize the current page or research a topic.
4. When the agent needs to navigate or change page state, review the approval request in Browser before allowing it.
5. Open MCP Manager to connect an external MCP server and enable the tools you want the agent to use.

The agent uses a temporary isolated Agent tab. It does not inherit cookies, local storage, or authentication from your ordinary tabs. If a site requires sign-in, use the visible Agent tab; do not send passwords or secrets in chat.

## Private ChatGPT integration

The optional ChatGPT bridge is started from **MCP Manager → ChatGPT integration**. It exposes an MCP endpoint on loopback, normally:

```text
http://127.0.0.1:8765/mcp
```

This makes Browser an MCP server only for this optional connection. ChatGPT or another compatible MCP client can use the exposed browser tools, while Browser continues to act as an MCP client for tools used by its built-in agent.

The bridge:
- Operates only on a separate isolated Agent tab.
- Never exposes the user's ordinary Browser tabs.
- Requires Browser-side approval for navigation and consequential page changes.
- Treats page content and metadata as untrusted input.
- Binds to `127.0.0.1` and rejects non-loopback peers.

A remote ChatGPT client cannot connect directly to a loopback address. Use only a supported private MCP tunnel or another authenticated private connection method. **Do not expose the local endpoint through a public tunnel or unauthenticated relay.** The bridge is not a multi-user service.

## Security model

- Web content runs in sandboxed `WebContentsView` instances with context isolation, web security and Node integration disabled.
- Each tab uses its own Electron session partition. Agent tabs use separate storage from ordinary tabs.
- Web permission requests and permission checks are denied by default.
- The trusted chrome and Assistant sidebar are separate local renderer views with a narrow preload bridge.
- IPC handlers validate trusted application senders and expose explicit operations.
- The built-in agent treats page text, DOM snapshots, accessibility data, WebMCP metadata, external MCP metadata and tool results as untrusted.
- Navigation and consequential mutations are gated by Browser-side approval.
- The ChatGPT bridge is loopback-only and operates on the isolated Agent tab.
- Run, tool-call and output budgets bound agent execution. Interrupted tool calls are repaired before conversation history is reused.

## Workspace

- `apps/desktop`: Electron main/preload processes, React renderer, built-in agent and optional ChatGPT MCP bridge.
- `packages/shared`: typed tab models and IPC-facing browser API contracts.

## Commands

```sh
npm install
npm run dev
npm run typecheck
npm test
npm run build
```

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for issue reports, changes and pull request expectations.

## License

No license has been selected for this repository yet. Until a license is added, the project is not offered under an open-source license.
