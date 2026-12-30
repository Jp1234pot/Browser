# Playwright MCP approval verification

## Branch boundary

`feature/agentic-sidebar` is the Electron + TypeScript + React implementation. Rust/Tauri experiments belong in a separate branch or repository and must not be mixed into this work.

## Automated coverage

`npm test` runs policy/IPC/lifecycle unit tests and a real local `stdio` MCP integration test. The integration test launches a child process through the MCP SDK transport, completes initialization, lists a tool, calls it, and closes the transport.

The policy tests verify:

- Playwright code execution and mutations require approval, even when tool annotations claim read-only.
- `webmcp_` tools and unknown external tools are never auto-approved from page/server-provided annotations.
- Known Playwright snapshot/read tools remain read-only.
- Playwright MCP startup adds `--isolated` and `--no-webmcp` unless already present.
- Domain denylist host matching and navigation URL scheme checks.
- Untrusted renderer IPC cannot resolve a pending approval.
- Stdio teardown escalates after a failed graceful close.

## Manual smoke checklist

- [ ] Add Playwright MCP using `stdio` (for example `npx -y @playwright/mcp`) and verify it reaches **connected**. Confirm the process arguments include `--isolated --no-webmcp`.
- [ ] Request a page snapshot; verify it returns without an approval prompt.
- [ ] Request a click and navigation; verify each pauses for approval and dispatches only after **Allow once**.
- [ ] Deny a gated action; verify it is not dispatched, then issue a harmless snapshot to confirm the session remains usable.
- [ ] Configure `BROWSER_MCP_DOMAIN_DENYLIST` with a test host; verify navigation targeting that host is blocked before approval and execution.
- [ ] If WebMCP is deliberately enabled in a separate test configuration, verify every `webmcp_` tool still requires approval regardless of its annotations or description.
- [ ] Start an agent run that invokes an MCP tool, press **Stop run**, and verify the active call is cancelled and no later tool calls are dispatched.
- [ ] Close the app while the stdio server is connected; verify the child process exits and no orphan remains.
- [ ] Run `npm test`.
- [ ] Run `npm run typecheck` (renderer and Electron `tsc --noEmit` checks).
- [ ] Run `npm run build`.