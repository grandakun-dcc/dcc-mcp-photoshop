# dcc-mcp-photoshop

Photoshop MCP server maintained in `grandakun-dcc/dcc-mcp-photoshop`. This replaces the former
Python/adobepy adapter with the implementation from [Photoshop-MCP-IMT](https://github.com/Immersive-Media-Technologies/photoshop-mcp-imt).

## Requirements

- Windows or macOS with Photoshop 2024 or newer running locally.
- Node.js 22 or newer for development and tests. The server itself supports Node.js 18+.
- An optional UXP panel for operations that need UXP and for reads while Photoshop is modal.

## Install from source

```bash
git clone https://github.com/grandakun-dcc/dcc-mcp-photoshop.git
cd dcc-mcp-photoshop
npm ci
npm run build
```

Connect a stdio MCP client to the compiled server:

```json
{
  "mcpServers": {
    "photoshop": {
      "command": "node",
      "args": ["/absolute/path/to/dcc-mcp-photoshop/dist/index.js"],
      "env": { "PS_MCP_FACADE": "1", "PS_MCP_UXP": "1" }
    }
  }
}
```

Use absolute executable and script paths for desktop clients. The `photoshop` client
entry remains the integration name. The package, command and MCP server name are
`dcc-mcp-photoshop`. Installing this source does not publish an npm package; use the local
compiled entry rather than `npx dcc-mcp-photoshop` until a package has been published.

## Tools and workflow

The compact facade exposes `ps_catalog`, `ps_do`, `ps_batch`, `ps_get_state`,
`ps_get_layers`, `ps_save_document`, `ps_export_frame`, `ps_execute_script`,
`ps_recipe` and `ps_skill`; `ps_uxp` appears when the UXP bridge is enabled.
Set `PS_MCP_FACADE=0` to expose the individual Photoshop tools instead.

The server supports documents, layers, text, selections, masks, adjustments,
filters, Smart Objects, artboards, exports and multi-step recipes. Adobe AI
features depend on the installed Photoshop version, account entitlements and
credits. See [the tool reference](docs/available-tools.md) and call `ps_skill`
for task-specific guidance.

Run `ps_do` with `operation: "ping"`, then `ps_get_state` before editing.
Inspect values and a preview after changes. A responding server or open port
alone does not prove Photoshop connectivity.

## Optional UXP bridge

`npm run build` creates `dist/uxp/dcc-mcp-photoshop-bridge.ccx`. Install it through
Creative Cloud, or load `uxp-plugin/manifest.json` using Adobe UXP Developer Tools.
Open **Plugins > dcc-mcp-photoshop Bridge** in Photoshop.

Set `PS_MCP_UXP=1` in the client environment. The plugin polls the authenticated
loopback bridge at `127.0.0.1:38452`; both sides use
`~/.dcc-mcp-photoshop/uxp-bridge.token`. Never commit or print that token.
The COM/AppleScript transport works without installing the optional panel.

## Migration from the Python adapter

- The Git repository, package and command retain the `dcc-mcp-photoshop` name.
- Python, adobepy and the DCC-MCP gateway are no longer used by this implementation.
- Replace the old gateway URL with the stdio configuration above.
- Existing Python imports, CLI lifecycle commands and `photoshop-*` lazy-loaded
  skill APIs are not compatible. Use the new facade or individual tools.
- Other DCC adapters and their gateway configuration are independent of this replacement.

## Development and verification

```bash
npm run check
node tools/selftest.mjs
npm run build:mcpb
```

`check` runs lint, type checking, unit tests and the server/UXP builds. The self-test
performs a read-only MCP handshake against a running Photoshop; it reports UXP
separately. The full upstream live test sweep edits a scratch document and must
not be used as a connection probe with production documents open.

## Provenance and license

Imported from Photoshop-MCP-IMT v1.1.4, commit `fb6f5ba40e0f0acb6419fd922918f7b550ace2e8`.
The prior Python implementation is maintained separately at
`grandakun/dcc-mcp-photoshop-legacy`. This repository starts with a fresh history.
See [migration provenance](docs/migration.md).

This distribution is based on Photoshop-MCP-IMT by Immersive Media Technologies,
which includes code from alisaitteke/photoshop-mcp. The original Apache-2.0
[LICENSE](LICENSE), [NOTICE](NOTICE) and MIT [third-party notices](THIRD-PARTY-NOTICES.md)
are preserved. This project is not affiliated with Adobe.
