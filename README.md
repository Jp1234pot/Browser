# Browser

A desktop AI browser foundation built with Electron, TypeScript, React, Vite, and Tailwind CSS.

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

- Browser pages are hosted in `WebContentsView` instances with context isolation, sandboxing, and Node integration disabled.
- The trusted chrome and sidebar are separate local renderer views with a narrow preload bridge.
- Web pages receive no preload bridge and cannot access Electron, Node.js, or MCP clients.
- IPC handlers live in the main process and expose only explicit tab operations.
- Each tab receives its own persistent Electron session partition.

## Layout

The main process owns the `BaseWindow`, chrome view, sidebar view, and web tab views. It calculates view bounds on resize. The renderer owns only browser chrome and assistant-panel presentation.
