# Browser persistence smoke test

Run against a packaged build. The database is stored at `app.getPath("userData")/browser.sqlite`.

1. Open several HTTP/HTTPS pages in separate tabs, navigate within one tab, and restart the app. Confirm the same tabs and active tab are restored.
2. Force-terminate the app while multiple tabs are open. Relaunch and confirm the last persisted tab URLs return. A navigation interrupted before its last committed URL may restore the previous URL.
3. Visit a page twice. Confirm it appears in History with its title and an increased visit count. Type part of its title or URL in the address bar and confirm history and bookmark suggestions appear.
4. Bookmark a page, restart the app, and confirm it remains in Bookmarks and autocomplete. Remove it and confirm it disappears.
5. Close several tabs. Open Recently closed and restore a selected tab. Confirm the stack order is newest-first and a reopened tab uses its original persistent session partition.
6. Close more than 25 tabs. Confirm the closed-tab stack retains only the 25 most recent entries.
7. Add and connect an MCP server. Confirm every discovered tool is unchecked by default and absent from the assistant tool list. Enable one tool and confirm only that tool becomes available. Disable it again and confirm manual testing and agent invocation are rejected.
8. Restart the app and confirm MCP tool consent choices persist. Disable the server and confirm no tools from it are exposed.
9. Inspect the database file permissions and verify it is created under the current user's Electron data directory, not in the repository.
10. Confirm no API keys or MCP header values appear in renderer devtools, tool arguments, or error messages.

The CI build validates TypeScript, bundling, dependency audit, and electron-builder packaging. These runtime checks still require launching the packaged application on each supported OS.
