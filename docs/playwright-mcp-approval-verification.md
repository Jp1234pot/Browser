# Playwright MCP approval verification

## Branch boundary

`feature/agentic-sidebar` is the Electron + TypeScript + React implementation. Rust/Tauri experiments belong in a separate branch or repository and must not be mixed into this work.

## Automated coverage

`npm test` runs policy/IPC/lifecycle unit tests and a real local `stdio` MCP integration test. The integration test launches a child process through the MCP SDK transport, completes initialization, lists a tool, calls it, and closes the transport.

Stdio MCP servers are launched through a supervised proxy. On Linux, the default requires `bwrap`, `prlimit`, `setpriv` (from util-linux), and `iproute2`. The MCP process runs in a private network namespace with loopback enabled only for a local proxy bridge. The bridge reaches a host-side Unix-socket broker; the broker enforces `BROWSER_MCP_EGRESS_ALLOWLIST` (comma-separated hostnames, exact or `*.example.com` patterns), resolves DNS on the host, rejects private/reserved DNS answers, and connects to the resolved IP directly to prevent DNS-rebinding between validation and connection. Only TCP ports 80 and 443 are allowed. If the egress allowlist is empty, external egress is denied. `BROWSER_MCP_DOMAIN_ALLOWLIST` is used as a fallback when the egress-specific variable is unset. The sandbox retains a read-only system root while masking host home/root, temporary state, logs, caches, and runtime state directories. Only the explicitly selected working directory is mounted read-only at `/workspace`; the Electron/Node bridge runtime is mounted separately when it lives outside system paths. The egress socket is mounted from a private per-server directory, then the host temporary directory is masked. `CAP_NET_ADMIN` is granted only long enough to enable the isolated loopback interface; `setpriv` removes it from the MCP process before server execution. An existing Playwright browser cache is mounted read-only at its isolated runtime path; if no cache exists, the sandbox uses a fresh temporary cache location. Private user/PID namespaces and address-space/file-size/file-descriptor/process limits remain active.

On macOS, the default requires `sandbox-exec` and applies a deny-by-default profile: only system paths, the selected working directory, the app/runtime bundle, and the dedicated Playwright browser cache are readable; writes are limited to temporary storage and network is denied. It applies file-size and descriptor limits but no cumulative CPU-time limit. The Linux egress broker is not enabled there. On Windows, stdio processes are assigned to a native Windows Job Object with kill-on-close, active-process, 50% CPU-rate, and memory limits. Job Objects do not provide filesystem or network isolation, and Windows AppContainer egress isolation is not implemented. Unsupported or missing process-containment helpers fail closed.

`BROWSER_MCP_ALLOW_UNSANDBOXED_STDIO=1` explicitly bypasses the Linux/macOS sandbox and Windows Job Object requirement. This is a compatibility escape hatch, not a secure mode. Process-tree supervision remains enabled; POSIX descendants use dedicated process groups and Windows teardown uses `taskkill /T`.
The Linux integration job installs Bubblewrap, iproute2, and util-linux, then exercises the real launch chain, private filesystem mounts, direct-network denial, capability dropping, and host-side proxy denial. It skips only when the runner kernel refuses user/PID/network namespaces or denies the `CAP_NET_ADMIN` permission required to bring the isolated loopback interface up; in that case, the manual Linux sandbox checks below remain required.\n\nThe policy tests verify:

- Playwright code execution and mutations require approval, even when tool annotations claim read-only.
- `webmcp_` tools and unknown external tools are never auto-approved from page/server-provided annotations.
- Known Playwright snapshot/read tools remain read-only.
- Playwright MCP startup adds `--isolated` and `--no-webmcp` unless already present.
- Domain denylist host matching and navigation URL scheme checks.
- Untrusted renderer IPC cannot resolve a pending approval.
- Stdio teardown escalates after a failed graceful close.
- Linux egress launch requires the broker, bridge, loopback setup, and namespace isolation.
- Windows launch selects the Job Object wrapper and reports its containment limits.
- Private, loopback, link-local, documentation, multicast, and reserved IP ranges are rejected by the egress policy.
- The stdio proxy terminates a descendant process when its MCP server is stopped.
## Manual smoke checklist

- [ ] Add Playwright MCP using `stdio` (for example `npx -y @playwright/mcp`) and verify it reaches **connected**. Confirm the process arguments include `--isolated --no-webmcp`.
- [ ] Request a page snapshot; verify it returns without an approval prompt.
- [ ] Request a click and navigation; verify each pauses for approval and dispatches only after **Allow once**.
- [ ] Deny a gated action; verify it is not dispatched, then issue a harmless snapshot to confirm the session remains usable.
- [ ] Configure `BROWSER_MCP_DOMAIN_DENYLIST` with a test host; verify navigation targeting that host is blocked before approval and execution.
- [ ] If WebMCP is deliberately enabled in a separate test configuration, verify every `webmcp_` tool still requires approval regardless of its annotations or description.
- [ ] Start an agent run that invokes an MCP tool, press **Stop run**, and verify the active call is cancelled and no later tool calls are dispatched.
- [ ] On Linux, install `bwrap`, `prlimit`, and `iproute2`; configure `BROWSER_MCP_EGRESS_ALLOWLIST=example.com,*.trusted.example`; verify an allowed HTTPS host works, an unlisted host fails, and a hostname resolving to a private address is rejected.
- [ ] On Linux, verify the MCP process cannot make direct network connections around the proxy and cannot write outside temporary directories.
- [ ] On macOS, verify `sandbox-exec` is available and the stdio server cannot access the network or write outside temporary directories.
- [ ] On Windows, verify the MCP child is assigned to a Job Object, descendants terminate with the wrapper, and CPU-rate/memory/process limits apply.
- [ ] Close the app while the stdio server is connected; verify the server and a spawned descendant both exit.
- [ ] Run `npm test`.
- [ ] Run `npm run typecheck` (renderer and Electron `tsc --noEmit` checks).
- [ ] Run `npm run build`.