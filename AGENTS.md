# dcc-mcp-photoshop

This repository contains the TypeScript implementation imported from Photoshop-MCP-IMT.
The former Python/adobepy adapter is no longer part of the active source tree.

## Build and checks

Use Node.js 22+ and npm. Run `npm ci`, then `npm run check`.
Run `node tools/selftest.mjs` for a read-only live Photoshop connection test.
Do not run the mutating full live sweep against production documents.

## Structure

- `src/core`: MCP server, registration and Photoshop session.
- `src/platform`: Windows COM, macOS AppleScript and optional UXP transport.
- `src/product`: compact facade and agent skill.
- `src/tools`: typed Photoshop operations and recipes.
- `uxp-plugin`: optional Photoshop panel.
- `skills/ps`: task-specific operational guidance.

## Maintenance

Keep the repository, npm package, command and MCP server named `dcc-mcp-photoshop`.
Preserve upstream LICENSE, NOTICE and THIRD-PARTY-NOTICES.md.
Keep build output, dependencies and local tokens out of Git.
Use manual GitHub releases. Registry publication is a separate explicit workflow.
Reply in Simplified Chinese; code, identifiers and commit messages are English.
