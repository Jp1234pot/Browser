# MCP approval gate smoke test

Run these checks in the packaged Electron application with a connected MCP server that exposes representative read-only, mutating, file, authentication, form, code, and `playwright:*` tools.

1. Confirm an explicitly read-only tool on an ordinary target runs without an approval prompt when no domain allowlist is configured.
2. Confirm an unannotated or mutating tool prompts before dispatch. Test **Allow once**, **Allow for this origin for session**, and **Deny**.
3. Confirm a session grant applies only to the approved origin and current main-process session. A different origin prompts; restarting the app clears the grant.
4. Confirm code-execution tools (including `exec_code`, shell/Python/JavaScript execution, and `playwright:evaluate`) prompt on every call. The session-grant action must not be offered or accepted for these tools.
5. Confirm file upload/download, authentication or storage mutation, and form-submit tools prompt on every call and do not receive an origin session grant.
6. Confirm `playwright:goto`, `playwright:click`, and `playwright:fill` are treated as mutating actions, while the supported read-only Playwright actions do not prompt unless domain policy requires it.
7. Set `BROWSER_MCP_DOMAIN_ALLOWLIST=example.com,*.trusted.example`. Confirm a target outside the list prompts and that an approved one-off call does not create a session grant.
8. Set `BROWSER_MCP_DOMAIN_DENYLIST=blocked.example`. Confirm matching targets are blocked without dispatch.
9. Leave an approval unanswered. Confirm it times out, returns a structured `MCP_APPROVAL_TIMEOUT` tool error to the agent, and the assistant stream continues to a normal tool-result or completion event.
10. Cancel an agent or manual call while approval is pending. Confirm it returns a structured cancellation error and never dispatches the tool.
11. Revoke MCP tool consent or disconnect the server while approval is pending. Confirm the call is rejected before dispatch.
12. Run the same mutating tool from Assistant and MCP Manager's manual test. Confirm both paths display the same main-process approval prompt.
