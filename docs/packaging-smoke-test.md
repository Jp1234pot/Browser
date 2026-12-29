# Desktop packaging smoke test

Run from the repository root:

```sh
npm install
npm run typecheck
npm run package
```

Check the packaged app on each target OS:

- Launch the installed app; confirm the chrome, sidebar, and first tab render.
- Resize the window and test minimum size, maximize/restore, and 100%, 125%, and 200% display scaling. Confirm no gaps or overlap.
- Switch tabs, create tabs, close the active and inactive tabs, then reopen a window. Confirm closed tabs stop consuming processes and storage is cleared.
- Focus the address bar, page controls, and assistant in turn. Confirm resizing and navigation do not steal focus.
- Read a page containing a harmless prompt-injection string. Confirm it is treated as page data and does not trigger an unapproved tool.
- Connect a read-only and a mutating MCP test server. Confirm read-only calls run, mutating calls pause for approval, and approval is scoped to the exact arguments and target.
- Start a stdio MCP server, quit normally, then force-close the app. Confirm the server process exits.
- Send oversized chat input, tool arguments, MCP results, and screenshot requests. Confirm limits reject or truncate them without freezing the UI.
- Inspect app logs and DevTools while saving provider credentials and exercising failed requests. Confirm API keys, bearer tokens, and authorization headers are never displayed.
