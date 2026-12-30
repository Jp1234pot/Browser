# MCP sidebar approval smoke test

Run in the packaged Electron application with a connected MCP server exposing representative read-only and mutating tools.

1. Confirm both Browser surfaces use `contextIsolation: true`, `nodeIntegration: false`, and the typed preload API.
2. Confirm the sidebar receives a main-process approval request and renders server ID, `serverId:toolName`, risk, origin, sanitized URL, redacted arguments, and expiry countdown.
3. Confirm **Allow once** resumes the pending call and the timeline transitions from `pending-approval` to `running`, then `completed` or `error`.
4. Confirm **Deny** and **Cancel / deny** prevent dispatch and show `denied`.
5. Confirm an eligible origin session grant is offered only when the main process marks it eligible.
6. Leave a prompt unanswered. Confirm the countdown expires and the timeline reaches `error` from the structured approval-timeout result.
7. Cancel the agent request while approval is pending. Confirm no tool dispatch occurs and the timeline exits its pending state.
8. Run a manual MCP Manager test that requires approval. Confirm the same inline sidebar card appears and resolves the request.
9. Confirm `mcp:list-tools` and `mcp:server-status` return only the typed, bounded fields exposed by preload.
10. Return a large accessibility snapshot containing nested fields named `password`, `token`, or `cookie`. Confirm sensitive values are redacted and output is truncated before it enters React timeline state or the manual-test result state.
11. Return URL arguments containing credential-like query parameters. Confirm the preview strips embedded credentials and redacts sensitive query values.
