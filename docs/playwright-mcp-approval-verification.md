# Playwright MCP approval verification

## Branch boundary

`feature/agentic-sidebar` is the Electron + TypeScript + React implementation. Rust/Tauri experiments belong in a separate branch or repository and must not be mixed into this work.

## Automated coverage

`npm test` runs policy/IPC/lifecycle unit tests and a real local `stdio` MCP integration test. The integration test launches a child process through the MCP SDK transport, completes initialization, lists a tool, calls it, and closes the transport.

Stdio MCP servers are launched through a supervised proxy. On Linux, the default requires `bwrap` and `prlimit`: the server runs with a read-only root filesystem, temporary writable directories, private user/PID/network namespaces, and CPU/address-space/file-size/file-descriptor/process limits. Network access is disabled inside this sandbox, including browser egress. Playwright MCP cannot navigate external sites in strict sandbox mode until a separately enforced egress-allowlist backend is available; do not enable unrestricted network sharing as a workaround. HTTP MCP transport is not subject to this stdio sandbox. On macOS, the default requires `sandbox-exec` and applies a deny-by-default filesystem/network profile with shell resource limits. Platforms without a supported sandbox backend fail closed.

Setting `BROWSER_MCP_ALLOW_UNSANDBOXED_STDIO=1` explicitly bypasses sandbox enforcement. This is a compatibility escape hatch, not a secure mode. Process-tree supervision remains enabled: POSIX descendants run in a dedicated process group; Windows teardown uses `taskkill /T`. Windows Job Objects/AppContainer isolation is not implemented in this build.

The policy tests verify:

- Playwright code execution and mutations require approval, even when tool annotations claim read-only.
- `webmcp_` tools and unknown external tools are never auto-approved from page/server-provided annotations.
- Known Playwright snapshot/read tools remain read-only.
- Playwright MCP startup adds `--isolated` and `--no-webmcp` unless already present.
- Domain denylist host matching and navigation URL scheme checks.
- Untrusted renderer IPC cannot resolve a pending approval.
- Stdio teardown escalates after a failed graceful close.\n- Linux/macOS sandbox launch policy and fail-closed behavior on unsupported platforms.\n- The stdio proxy terminates a descendant process when its MCP server is stopped.

## Manual smoke checklist

- [ ] Add Playwright MCP using `stdio` (for example `npx -y @playwright/mcp`) and verify it reaches **connected**. Confirm the process arguments include `--isolated --no-webmcp`.
- [ ] Request a page snapshot; verify it returns without an approval prompt.
- [ ] Request a click and navigation; verify each pauses for approval and dispatches only after **Allow once**.
- [ ] Deny a gated action; verify it is not dispatched, then issue a harmless snapshot to confirm the session remains usable.
- [ ] Configure `BROWSER_MCP_DOMAIN_DENYLIST` with a test host; verify navigation targeting that host is blocked before approval and execution.
- [ ] If WebMCP is deliberately enabled in a separate test configuration, verify every `webmcp_` tool still requires approval regardless of its annotations or description.
- [ ] Start an agent run that invokes an MCP tool, press **Stop run**, and verify the active call is cancelled and no later tool calls are dispatched.
- [ ] On Linux, verify `bwrap` and `prlimit` are installed; connect a stdio MCP server and verify it has no network access and cannot write outside temporary directories.\n- [ ] On macOS, verify `sandbox-exec` is available and the stdio server cannot access the network or write outside temporary directories.\n- [ ] On Windows, verify stdio startup is blocked by default; only enable the explicit unsandboxed override for a trusted test server.\n- [ ] Close the app while the stdio server is connected; verify the server and a spawned descendant both exit.
- [ ] Run `npm test`.
- [ ] Run `npm run typecheck` (renderer and Electron `tsc --noEmit` checks).
- [ ] Run `npm run build`.