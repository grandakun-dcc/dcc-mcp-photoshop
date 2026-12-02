# Implementation replacement

- Project: `grandakun-dcc/dcc-mcp-photoshop`.
- Source: https://github.com/Immersive-Media-Technologies/photoshop-mcp-imt, tag `v1.1.4`, commit `fb6f5ba40e0f0acb6419fd922918f7b550ace2e8`.
- Previous implementation: `grandakun/dcc-mcp-photoshop-legacy`, outside the DCC organization.
- This repository has a fresh initial commit and does not import either project's Git history.
- Replacement version: `1.0.0`.
- Method: replace tracked source files with the upstream implementation, then
  adapt project/package/server/plugin identity and local installation documentation.
- Public tool names and `PS_MCP_*` configuration stay compatible with the imported
  implementation. Python adapter APIs are intentionally not retained.
- LICENSE, NOTICE and THIRD-PARTY-NOTICES.md are copied without modification.
- The changelog describes this distribution's releases.
- `server.json` is a registry template. Its MCPB digest is populated from a real
  GitHub release by the manually invoked registry workflow before publication.
