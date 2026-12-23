# Contributing to Iota

Thank you for your interest in improving **Iota**!

## Repository Layout

- `packages/shared` (`@iota-research/shared`) — shared types, protocol schemas, pure-TS SHA-256, URL/CSV helpers.
- `packages/workspace` (`@iota-research/workspace`) — persistent session store, Markdown research document renderer, search, and exporters.
- `packages/mcp-server` (`@iota-research/mcp-server`) — stdio MCP server, authenticated WebSocket bridge, and Native Messaging host.
- `packages/extension` (`@iota-research/extension`) — Chromium Manifest V3 extension, DOM extractor, and popup UI.
- `scripts/` — icon generator and extension release packager.

## Development Workflow

```bash
npm install
npm run build
npm run typecheck
npm test
npm run demo
```

## Code Standards

- Maintain strict TypeScript (`strict: true`) across all workspaces.
- Keep `packages/shared` free of Node-only built-ins so the browser extension can bundle it cleanly.
- Add unit or integration tests (`node:test`) for every new extraction rule, workspace behavior, exporter edge case, or MCP tool change.
- Never add arbitrary relevance scores or bypasses for logins, paywalls, or anti-bot protections.
