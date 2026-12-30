# Browser

A desktop AI browser foundation built with Electron, TypeScript, React, Vite, and Tailwind CSS.

`feature/agentic-sidebar` is the Electron + TypeScript + React implementation. Rust/Tauri experiments stay in a separate branch or repository.

## Workspace

- `apps/desktop`: Electron main/preload processes and the React renderer.
- `packages/shared`: typed tab models and IPC-facing browser API contracts.

## Requirements

- Node.js 20.19+ or 22.12+
- npm 10+
- A supported desktop OS for Electron

## Commands

```sh
npm install
npm run dev
npm run typecheck
npm run build
```

## Security model

- Every `WebContentsView` enables context isolation, sandboxing, web security, and disables Node integration and insecure content.
- The trusted chrome and sidebar are separate local renderer views with a narrow preload bridge.
- Web pages receive no preload bridge and cannot access Electron, Node.js, or MCP clients.
- IPC handlers live in the main process, validate trusted application senders, and expose explicit operations.
- Playwright MCP uses isolated mode with WebMCP disabled by default. Mutating, unknown, and code-execution tools require approval; page-provided annotations cannot grant trust.
- Agent runs have bounded tool-call, response, and tool-output budgets. Stop run cancels the active tool call.
- Each tab receives its own persistent Electron session partition.

## Layout

The main process owns the `BaseWindow`, chrome view, sidebar view, and web tab views. It calculates view bounds on resize. The renderer owns only browser chrome and assistant-panel presentation.
