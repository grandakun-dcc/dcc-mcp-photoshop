# Shared gateway acceptance

Validated on 2026-12-03 with Windows, Photoshop 26.2 and DCC gateway 0.20.53.

- The adapter reused the existing Node Photoshop backend through stdio.
- The shared gateway exposed four discovery/call primitives. Search found the
  Photoshop instance, and describe returned the complete `ps_do` argument schema.
- Calls through the gateway reached the real Photoshop process: ping, version,
  document state and `ps_skill` all succeeded.
- A task-owned 64x64 PNG was opened for image-path acceptance. The gateway
  returned a native JPEG image block containing 12,222 bytes; it was decoded and
  visually inspected. The JSON mirror correctly omitted duplicate base64 data.
- The temporary document was closed without saving. Original document count and
  the source PNG hash were unchanged. Adapter shutdown removed its registry row.
- Lint, TypeScript checks, unit tests and server/UXP builds passed. Adapter tests
  cover schemas, correlation, error/image preservation, MCP forwarding, serialized
  calls, browser-origin rejection and preserving unrelated registry entries.

This verifies the COM-backed Photoshop path and local gateway integration. It
does not certify macOS, the optional UXP fallback, Adobe AI features, or the old
Python/adobepy tool API. Run `npm run test:gateway` on each recipient's machine.
