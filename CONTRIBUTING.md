# Contributing

Thanks for taking an interest in Browser.

## Before opening a change

- Search existing issues and pull requests for related work.
- For a bug report, include the operating system, Node.js and npm versions, reproduction steps, expected behavior and actual behavior.
- For a security concern, avoid posting exploitable details publicly. Contact the repository owner privately first.

## Development

1. Fork the repository or create a feature branch.
2. Install dependencies with `npm install`.
3. Make a focused change and add or update tests where practical.
4. Run the relevant checks:

   ```sh
   npm test
   npm run typecheck
   npm run build
   ```

5. Open a pull request with a concise description, the reason for the change, test results and any known limitations.

## Pull request expectations

- Keep changes scoped to one problem or feature.
- Preserve the Electron security boundaries and isolated Agent-tab model.
- Do not add permissions, expose ordinary Browser tabs, or weaken approval checks without explaining the security impact.
- Treat page content, MCP metadata and tool results as untrusted.
- Do not commit API keys, credentials, user data, build output or local configuration.
- Include screenshots or short recordings for visible UI changes when useful.

There is no contributor license agreement at this time. Contributions remain subject to the repository's eventual license decision.
