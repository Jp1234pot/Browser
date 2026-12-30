# Playwright MCP approval verification

## Automated coverage

Run `npm test` for policy and IPC/lifecycle tests. The suite checks that Playwright code execution and page mutations require approval, read-only snapshots do not, denylist host matching is enforced, untrusted renderer IPC cannot resolve an approval, and stdio teardown escalates after a failed graceful close.

## Manual smoke checklist

- [ ] Add a Playwright MCP server using `stdio`; verify it starts and reaches **connected**.
- [ ] Request a page snapshot; verify the result is returned without an approval prompt.
- [ ] Request a click and a navigation; verify each pauses for approval and dispatches only after **Allow once**.
- [ ] Deny a gated action; verify it is not dispatched, then issue a harmless snapshot to confirm the session remains usable.
- [ ] Configure `BROWSER_MCP_DOMAIN_DENYLIST` with a test host; verify navigation targeting that host is blocked before approval and execution.
- [ ] Close the app while the stdio server is connected; verify the child process exits and no orphan remains.
- [ ] Run `npx tsc -p apps/desktop/tsconfig.renderer.json --noEmit` and `npx tsc -p apps/desktop/tsconfig.electron.json --noEmit` (also covered by `npm run typecheck`).
- [ ] Run `npm run build`.
